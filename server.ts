import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import dns from 'dns/promises';
import net from 'net';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MAX_PAYLOAD_MB = 18;
const MAX_PDF_BYTES = 14 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15000;
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

// Shared Gemini client (server-side only)
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Brief in-memory token verification cache (avoids repeated round-trips within 60s)
const verifiedTokens = new Map<string, number>();

function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
      return true;
    }
    // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1
    const v4Match = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Match) {
      return isPrivateOrReservedIp(v4Match[1]);
    }
    return false;
  }
  return true;
}

async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Please enter a valid PDF URL starting with https:// or http://.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// PDF links are supported.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Local or internal URLs are not allowed.');
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Private or reserved network addresses are not allowed.');
    }
    return parsed;
  }

  const records = await dns.lookup(hostname, { all: true });
  if (!records.length) {
    throw new Error('Could not resolve the PDF link host.');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('That URL points to a private or restricted network address.');
    }
  }
  return parsed;
}

async function fetchCircularFileFromUrl(initialUrl: string): Promise<{ base64: string; mimeType: string; finalUrl: string }> {
  let currentUrl = initialUrl;
  const maxRedirects = 4;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const safeUrl = await assertSafePublicUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    let response: globalThis.Response;
    try {
      response = await fetch(safeUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'JobVault-Circular-Reader/1.0',
          Accept: 'application/pdf,image/png,image/jpeg,image/webp,*/*;q=0.5',
        },
      });
    } catch (err: any) {
      clearTimeout(timer);
      if (err?.name === 'AbortError') {
        throw new Error('Timed out downloading the PDF link. Try uploading the file directly.');
      }
      throw new Error('Could not download the file from that link. Try uploading the PDF directly.');
    }

    if (response.status >= 300 && response.status < 400) {
      clearTimeout(timer);
      const location = response.headers.get('location');
      if (!location) {
        throw new Error('PDF link redirected without a destination.');
      }
      currentUrl = new URL(location, safeUrl).toString();
      continue;
    }

    if (!response.ok) {
      clearTimeout(timer);
      throw new Error(`The portal returned status ${response.status} for that link. Try uploading the PDF directly.`);
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_PDF_BYTES) {
      clearTimeout(timer);
      throw new Error('The linked file is larger than 14 MB. Please upload a smaller PDF.');
    }

    let arrayBuf: ArrayBuffer;
    try {
      arrayBuf = await response.arrayBuffer();
    } finally {
      clearTimeout(timer);
    }

    if (arrayBuf.byteLength === 0) {
      throw new Error('The linked file was empty.');
    }
    if (arrayBuf.byteLength > MAX_PDF_BYTES) {
      throw new Error('The linked file exceeds the 14 MB limit.');
    }

    const buffer = Buffer.from(arrayBuf);
    const headerType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

    // Detect MIME type via magic bytes when headers are generic
    let mimeType = headerType;
    if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
      mimeType = 'application/pdf';
    } else if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
      mimeType = 'image/png';
    } else if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      mimeType = 'image/jpeg';
    } else if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
      mimeType = 'image/webp';
    }

    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      throw new Error(
        'That link did not return a PDF or circular image (it may require login or return an HTML webpage). Download the PDF and upload it instead.'
      );
    }

    return {
      base64: buffer.toString('base64'),
      mimeType,
      finalUrl: safeUrl.toString(),
    };
  }

  throw new Error('Too many redirects while fetching the PDF link.');
}

async function verifyBearerToken(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({ error: 'Please sign in with Google before extracting a circular.' });
    return;
  }

  const token = match[1].trim();
  if (!token || token.length < 20) {
    res.status(401).json({ error: 'Invalid Google session token.' });
    return;
  }

  const now = Date.now();
  const cachedExpiry = verifiedTokens.get(token);
  if (cachedExpiry && cachedExpiry > now) {
    next();
    return;
  }

  try {
    const infoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`);
    if (!infoRes.ok) {
      verifiedTokens.delete(token);
      res.status(401).json({ error: 'Your Google session expired. Please sign in again.' });
      return;
    }
    const info = (await infoRes.json()) as { expires_in?: string; email?: string };
    const expiresInSec = Math.max(0, Number(info.expires_in) || 0);
    if (expiresInSec <= 0) {
      res.status(401).json({ error: 'Your Google session expired. Please sign in again.' });
      return;
    }
    const ttlMs = Math.min(60_000, expiresInSec * 1000);
    verifiedTokens.set(token, now + ttlMs);
    if (verifiedTokens.size > 200) {
      for (const [key, exp] of verifiedTokens.entries()) {
        if (exp <= now) verifiedTokens.delete(key);
      }
    }
    next();
  } catch {
    res.status(502).json({ error: 'Could not verify your Google sign-in right now. Please try again.' });
  }
}

const CIRCULAR_SCHEMA = {
  type: 'object',
  properties: {
    organization: {
      type: 'string',
      description: 'Issuing ministry, government directorate, bank, authority, or company name.',
    },
    postName: {
      type: 'string',
      description: 'Primary or first advertised job post title. If multiple posts exist, pick the most prominent one and list the rest in additionalPosts.',
    },
    circularRef: {
      type: 'string',
      description: 'Official circular or memo reference number, or empty string if absent.',
    },
    grade: {
      type: 'string',
      description: 'Official pay grade (e.g., Grade-9, Grade-13, BPS-17, Pay Level 6), or empty string if absent.',
    },
    salary: {
      type: 'string',
      description: 'Pay scale or monthly salary range including currency, e.g., BDT 22,000 - 53,060.',
    },
    vacancies: {
      type: 'string',
      description: 'Number of vacant posts for this role, e.g., 12.',
    },
    startDate: {
      type: 'string',
      description: 'ONLINE APPLICATION starting date in YYYY-MM-DD format (e.g. আবেদনপত্র পূরণ ও পরীক্ষার ফি জমাদান শুরুর তারিখ / Online application starts). Convert Bangla digits (০-৯) and DD/MM/YYYY dates to YYYY-MM-DD. Do NOT use the circular memo/publication date or age calculation cutoff date. Empty string if not stated.',
    },
    endDate: {
      type: 'string',
      description: 'ONLINE APPLICATION closing/last date in YYYY-MM-DD format (e.g. আবেদনপত্র জমাদানের শেষ তারিখ ও সময় / Last date of online submission). Convert Bangla digits (০-৯) and DD/MM/YYYY dates to YYYY-MM-DD. Do NOT use the circular memo/publication date, age cutoff date, or exam date. Empty string if not stated.',
    },
    qualifications: {
      type: 'string',
      description: 'Concise summary of required education, degrees, CGPA/division, skills, and experience.',
    },
    ageLimit: {
      type: 'string',
      description: 'Age limit and quota/relaxation details if stated, else empty string.',
    },
    applicationFee: {
      type: 'string',
      description: 'Application fee and payment method (e.g., BDT 223 via Teletalk SMS), else empty string.',
    },
    applyUrl: {
      type: 'string',
      description: 'Official online application portal URL mentioned in the circular, else empty string.',
    },
    admitCardHint: {
      type: 'string',
      description: 'Any note about how admit cards or exam notifications will be issued, else empty string.',
    },
    additionalPosts: {
      type: 'array',
      description: 'All job posts listed in this circular when there are 2 or more positions (include the primary post too for easy selection).',
      items: {
        type: 'object',
        properties: {
          postName: { type: 'string' },
          grade: { type: 'string' },
          salary: { type: 'string' },
          vacancies: { type: 'string' },
          qualifications: { type: 'string' },
          applicationFee: { type: 'string' },
        },
        required: ['postName', 'grade', 'salary', 'vacancies', 'qualifications', 'applicationFee'],
      },
    },
  },
  required: [
    'organization',
    'postName',
    'circularRef',
    'grade',
    'salary',
    'vacancies',
    'startDate',
    'endDate',
    'qualifications',
    'ageLimit',
    'applicationFee',
    'applyUrl',
    'admitCardHint',
    'additionalPosts',
  ],
};

function sanitizeString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const BANGLA_DIGITS: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

const MONTH_NAME_MAP: Record<string, string> = {
  jan: '01', january: '01', 'জানুয়ারি': '01', 'জানুয়ারি': '01', 'জানু': '01',
  feb: '02', february: '02', 'ফেব্রুয়ারি': '02', 'ফেব্রুয়ারি': '02', 'ফেব্রু': '02',
  mar: '03', march: '03', 'মার্চ': '03',
  apr: '04', april: '04', 'এপ্রিল': '04',
  may: '05', 'মে': '05',
  jun: '06', june: '06', 'জুন': '06',
  jul: '07', july: '07', 'জুলাই': '07',
  aug: '08', august: '08', 'আগস্ট': '08', 'আগষ্ট': '08',
  sep: '09', sept: '09', september: '09', 'সেপ্টেম্বর': '09',
  oct: '10', october: '10', 'অক্টোবর': '10',
  nov: '11', november: '11', 'নভেম্বর': '11',
  dec: '12', december: '12', 'ডিসেম্বর': '12',
};

function toAsciiDigits(input: string): string {
  return input.replace(/[০-৯]/g, (d) => BANGLA_DIGITS[d] || d);
}

function isValidYmd(y: number, m: number, d: number): boolean {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function normalizeIsoDate(raw: unknown): string {
  const cleaned = toAsciiDigits(sanitizeString(raw)).replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  // Already YYYY-MM-DD (optionally followed by time text)
  const ymd = cleaned.match(/\b(20\d{2}|19\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const d = Number(ymd[3]);
    if (isValidYmd(y, m, d)) return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY (standard in Bangladesh circulars)
  const dmy = cleaned.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2}|19\d{2})\b/);
  if (dmy) {
    const first = Number(dmy[1]);
    const second = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (isValidYmd(year, second, first)) {
      return `${year}-${pad2(second)}-${pad2(first)}`;
    }
    if (isValidYmd(year, first, second)) {
      return `${year}-${pad2(first)}-${pad2(second)}`;
    }
  }

  // "15 December 2026" or "১৫ ডিসেম্বর ২০২৬"
  const dayMonthYear = cleaned.match(/(\d{1,2})\s+([^\d\s]+)\s+(20\d{2}|19\d{2})/);
  if (dayMonthYear) {
    const d = Number(dayMonthYear[1]);
    const mToken = dayMonthYear[2].toLowerCase().replace(/\.$/, '');
    const y = Number(dayMonthYear[3]);
    const mm = MONTH_NAME_MAP[mToken];
    if (mm && isValidYmd(y, Number(mm), d)) {
      return `${y}-${mm}-${pad2(d)}`;
    }
  }

  // "December 15 2026"
  const monthDayYear = cleaned.match(/([^\d\s]+)\s+(\d{1,2})\s+(20\d{2}|19\d{2})/);
  if (monthDayYear) {
    const mToken = monthDayYear[1].toLowerCase().replace(/\.$/, '');
    const d = Number(monthDayYear[2]);
    const y = Number(monthDayYear[3]);
    const mm = MONTH_NAME_MAP[mToken];
    if (mm && isValidYmd(y, Number(mm), d)) {
      return `${y}-${mm}-${pad2(d)}`;
    }
  }

  return sanitizeString(raw);
}

function normalizeExtractedResult(raw: any, fallbackUrl: string) {
  const additionalPosts = Array.isArray(raw?.additionalPosts)
    ? raw.additionalPosts
        .filter((p: any) => p && typeof p.postName === 'string' && p.postName.trim())
        .slice(0, 40)
        .map((p: any) => ({
          postName: sanitizeString(p.postName),
          grade: sanitizeString(p.grade),
          salary: sanitizeString(p.salary),
          vacancies: sanitizeString(p.vacancies),
          qualifications: sanitizeString(p.qualifications),
          applicationFee: sanitizeString(p.applicationFee),
        }))
    : [];

  return {
    organization: sanitizeString(raw?.organization),
    postName: sanitizeString(raw?.postName),
    circularRef: sanitizeString(raw?.circularRef),
    grade: sanitizeString(raw?.grade),
    salary: sanitizeString(raw?.salary),
    vacancies: sanitizeString(raw?.vacancies),
    startDate: normalizeIsoDate(raw?.startDate),
    endDate: normalizeIsoDate(raw?.endDate),
    qualifications: sanitizeString(raw?.qualifications),
    ageLimit: sanitizeString(raw?.ageLimit),
    applicationFee: sanitizeString(raw?.applicationFee),
    applyUrl: sanitizeString(raw?.applyUrl) || fallbackUrl,
    admitCardHint: sanitizeString(raw?.admitCardHint),
    additionalPosts,
  };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  // Scoped CORS for same-origin and Chrome Extension callers
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && origin.startsWith('chrome-extension://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: `${MAX_PAYLOAD_MB}mb` }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // SSRF-safe authenticated proxy so external PDF URLs can be previewed inline without X-Frame-Options issues
  app.post('/api/preview-circular', verifyBearerToken, async (req: Request, res: Response) => {
    const pdfUrl = typeof req.body?.pdfUrl === 'string' ? req.body.pdfUrl.trim() : '';
    if (!pdfUrl) {
      res.status(400).json({ error: 'Please enter a PDF or image URL to preview.' });
      return;
    }
    try {
      const fetched = await fetchCircularFileFromUrl(pdfUrl);
      const buffer = Buffer.from(fetched.base64, 'base64');
      res.setHeader('Content-Type', fetched.mimeType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(buffer);
    } catch (err: any) {
      const msg = typeof err?.message === 'string' ? err.message : 'Could not load PDF preview.';
      const status = msg.includes('not allowed') || msg.includes('valid PDF URL') || msg.includes('did not return a PDF') ? 400 : 502;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/extract-circular', verifyBearerToken, async (req: Request, res: Response) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({ error: 'Gemini API key is not configured. Check Settings > Secrets.' });
      return;
    }

    try {
      const { pdfBase64, mimeType, pdfUrl, rawText, sourceUrl } = req.body ?? {};
      const cleanedSourceUrl = typeof sourceUrl === 'string' && /^https?:\/\//i.test(sourceUrl.trim()) ? sourceUrl.trim() : '';

      const instructionPrompt =
        'Extract all job circular details accurately from the attached circular (PDF, image, or text). ' +
        'Translate Bangla or non-English headings/values into clear, concise English while keeping proper names, official post titles, circular numbers, currency figures, and URLs intact. ' +
        'CRITICAL DATE RULES: Look carefully at EVERY page (especially bottom instruction sections and tables) for the ONLINE APPLICATION window: ' +
        '(1) startDate = when online application submission starts (e.g., "আবেদনপত্র পূরণ ও পরীক্ষার ফি জমাদান শুরুর তারিখ ও সময়", "Online application starts", "Starting Date"). ' +
        '(2) endDate = the final deadline for submitting the online application (e.g., "আবেদনপত্র জমাদানের শেষ তারিখ ও সময়", "Last date of submission", "Closing Date"). ' +
        'NEVER confuse startDate/endDate with the circular memo/publication date at the top, the age-calculation cutoff date ("বয়স গণনার তারিখ"), or exam dates. ' +
        'Convert ALL Bangla digits (০-৯) and DD/MM/YYYY or DD.MM.YYYY or month-name dates strictly into YYYY-MM-DD format (e.g., "১৫/০১/২০২৬" -> "2026-01-15"). ' +
        'If multiple job posts appear in the same circular table, put the first/main post in the top-level fields and include EVERY advertised post inside additionalPosts. ' +
        'Leave fields as empty strings if not stated—never invent or guess dates, salaries, or URLs.';

      const systemInstruction =
        'You are a careful document reader specializing in Bangladesh government (Teletalk, PSC, ministries, banks) and private job recruitment circulars. Pay extra attention to Bangla numerals, DD/MM/YYYY dates, and multi-page application schedules. Return only factual fields present in the source document.';

      const inputParts: any[] = [];
      let fallbackUrl = cleanedSourceUrl;

      if (typeof pdfBase64 === 'string' && pdfBase64.trim().length > 0) {
        const normalizedMime = typeof mimeType === 'string' ? mimeType.toLowerCase().trim() : 'application/pdf';
        const effectiveMime = normalizedMime === 'image/jpg' ? 'image/jpeg' : normalizedMime;
        if (!ALLOWED_MIME_TYPES.has(effectiveMime)) {
          res.status(400).json({ error: 'Please upload a PDF, PNG, JPG, or WEBP circular file.' });
          return;
        }
        const strippedBase64 = pdfBase64.replace(/^data:[^;]+;base64,/, '');
        const approxBytes = Math.ceil((strippedBase64.length * 3) / 4);
        if (approxBytes > MAX_PDF_BYTES) {
          res.status(400).json({ error: 'Uploaded file is too large. Maximum size is 14 MB.' });
          return;
        }

        inputParts.push({
          type: effectiveMime === 'application/pdf' ? 'document' : 'image',
          mime_type: effectiveMime,
          data: strippedBase64,
        });
        inputParts.push({ type: 'text', text: instructionPrompt });
      } else if (typeof pdfUrl === 'string' && pdfUrl.trim().length > 0) {
        const fetched = await fetchCircularFileFromUrl(pdfUrl.trim());
        fallbackUrl = cleanedSourceUrl || fetched.finalUrl;
        inputParts.push({
          type: fetched.mimeType === 'application/pdf' ? 'document' : 'image',
          mime_type: fetched.mimeType,
          data: fetched.base64,
        });
        inputParts.push({ type: 'text', text: instructionPrompt });
      } else if (typeof rawText === 'string' && rawText.trim().length >= 20) {
        inputParts.push({
          type: 'text',
          text: `${instructionPrompt}\n\nCircular text:\n${rawText.trim().slice(0, 60000)}`,
        });
      } else {
        res.status(400).json({
          error: 'Upload a circular PDF/image, paste a PDF URL, or paste circular text (at least 20 characters).',
        });
        return;
      }

      const primaryModel = (process.env.GEMINI_MODEL || '').trim() || 'gemini-helium';
      const fallbackModels = Array.from(new Set([primaryModel, 'gemini-3.5-flash-lite', 'gemini-helium']));

      let interaction: any = null;
      let lastErr: any = null;

      for (const candidateModel of fallbackModels) {
        try {
          interaction = await ai.interactions.create({
            model: candidateModel,
            input: inputParts,
            system_instruction: systemInstruction,
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: CIRCULAR_SCHEMA,
            },
            generation_config: {
              thinking_level: candidateModel === 'gemini-helium' ? 'medium' : 'low',
            },
            store: false,
          });
          lastErr = null;
          break;
        } catch (modelErr: any) {
          lastErr = modelErr;
          const status = Number(modelErr?.status) || 0;
          const errMsg = String(modelErr?.message || '').toLowerCase();
          const isRetryableQuota =
            status === 429 ||
            status === 503 ||
            errMsg.includes('quota') ||
            errMsg.includes('rate limit') ||
            errMsg.includes('resource_exhausted') ||
            errMsg.includes('overloaded');
          if (!isRetryableQuota) {
            throw modelErr;
          }
          // Continue to next lighter fallback model
        }
      }

      if (!interaction && lastErr) {
        throw lastErr;
      }

      const outputText = interaction?.output_text?.trim();
      if (!outputText) {
        res.status(502).json({ error: 'Could not extract fields from that circular. Please try another copy or paste the text.' });
        return;
      }

      let parsed: any;
      try {
        parsed = JSON.parse(outputText);
      } catch {
        const jsonMatch = outputText.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
          res.status(502).json({ error: 'The extractor returned an unreadable response. Please retry.' });
          return;
        }
        parsed = JSON.parse(jsonMatch[0]);
      }

      const normalized = normalizeExtractedResult(parsed, fallbackUrl);
      res.json({ extracted: normalized });
    } catch (err: any) {
      const msg = typeof err?.message === 'string' ? err.message : 'Failed to extract circular details.';
      const status = err?.status || (msg.includes('not allowed') || msg.includes('valid PDF URL') || msg.includes('did not return a PDF') ? 400 : 500);
      if (status === 403) {
        res.status(403).json({ error: 'Gemini API permission denied. Please check your key in Settings > Secrets.' });
        return;
      }
      if (status === 429) {
        res.status(429).json({
          error: 'Free Gemini quota limit reached on both primary and fallback models. Wait a minute, paste shorter text, or add the job details manually.',
        });
        return;
      }
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: msg });
    }
  });

  // Mount Vite in development, serve static dist in production
  const isProduction = process.env.NODE_ENV === 'production';
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (req: Request, res: Response) => {
        if (req.path.startsWith('/api/')) {
          res.status(404).json({ error: 'Not found' });
          return;
        }
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`JobVault server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
