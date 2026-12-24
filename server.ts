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
const FETCH_TIMEOUT_MS = 60000;
const PDF_CACHE_TTL_MS = 3 * 60_000;
const MAX_PDF_CACHE_ENTRIES = 6;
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

type CachedCircularFile = { base64: string; mimeType: string; finalUrl: string };
const recentPdfCache = new Map<string, { value: CachedCircularFile; expiresAt: number }>();
const inFlightPdfFetches = new Map<string, Promise<CachedCircularFile>>();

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

function isAbortError(err: any): boolean {
  const name = String(err?.name || '');
  const msg = String(err?.message || '').toLowerCase();
  return name === 'AbortError' || name === 'TimeoutError' || msg.includes('aborted') || msg.includes('timeout');
}

async function downloadCircularOnce(initialUrl: string): Promise<CachedCircularFile> {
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
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'application/pdf,image/png,image/jpeg,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,bn;q=0.8',
          Referer: `${safeUrl.origin}/`,
        },
      });
    } catch (err: any) {
      clearTimeout(timer);
      if (isAbortError(err)) {
        throw new Error(
          'The portal took too long to respond while downloading this PDF. Download it in your browser and use Upload PDF instead.'
        );
      }
      throw new Error(
        'Could not connect to that PDF link. Download it in your browser and use Upload PDF instead.'
      );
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
      throw new Error(
        `The portal returned status ${response.status} for that link. Try downloading and uploading the PDF directly.`
      );
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_PDF_BYTES) {
      clearTimeout(timer);
      throw new Error('The linked file is larger than 14 MB. Please upload a smaller PDF.');
    }

    let arrayBuf: ArrayBuffer;
    try {
      arrayBuf = await response.arrayBuffer();
    } catch (err: any) {
      if (isAbortError(err)) {
        throw new Error(
          'Download timed out while receiving the PDF bytes. The portal may be slow — download it in your browser and use Upload PDF instead.'
        );
      }
      throw new Error(
        'The connection dropped while downloading the PDF. Try again or upload the file directly.'
      );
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

async function fetchCircularFileFromUrl(initialUrl: string): Promise<CachedCircularFile> {
  const key = initialUrl.trim();
  const now = Date.now();

  const cached = recentPdfCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  if (cached) {
    recentPdfCache.delete(key);
  }

  // Deduplicate simultaneous preview + extract requests for the same URL
  const existingPromise = inFlightPdfFetches.get(key);
  if (existingPromise) {
    return existingPromise;
  }

  const fetchPromise = (async () => {
    try {
      const value = await downloadCircularOnce(key);
      // Keep cache small and bounded
      if (recentPdfCache.size >= MAX_PDF_CACHE_ENTRIES) {
        const oldestKey = recentPdfCache.keys().next().value;
        if (oldestKey) recentPdfCache.delete(oldestKey);
      }
      recentPdfCache.set(key, { value, expiresAt: Date.now() + PDF_CACHE_TTL_MS });
      return value;
    } catch (e: any) {
      if (e && typeof e === 'object') e.isSource = true; // already a user-friendly message
      throw e;
    } finally {
      inFlightPdfFetches.delete(key);
    }
  })();

  inFlightPdfFetches.set(key, fetchPromise);
  return fetchPromise;
}

/**
 * Turns any Gemini / download / parsing failure into one clear JSON body:
 * { error: <what happened + what to do>, title: <short heading>, code: <machine code> }.
 * Raw provider errors are only logged, never shown to the user.
 */
function sendApiError(res: Response, err: any, fallbackMessage: string) {
  const raw = String(err?.message || '');
  const low = raw.toLowerCase();
  const st = Number(err?.status) || 0;
  let status = 500;
  let code = 'UNKNOWN';
  let title = 'Something went wrong';
  let error = fallbackMessage;

  if (err?.isSource) {
    [status, code, title] = [400, 'SOURCE', 'Could not get the PDF from that link'];
    error = raw || fallbackMessage;
  } else if (st === 429 || /quota|rate.?limit|resource_exhausted|too many requests/.test(low)) {
    [status, code, title] = [429, 'AI_QUOTA', 'Gemini limit reached'];
    error = 'The free Gemini quota is used up on all available models. Wait 1-2 minutes and click Extract again, or fill the details in manually.';
  } else if (st === 403 || /permission|api key not valid|api_key_invalid|billing|unauthenticated/.test(low) || (st === 401 && /key|credential/.test(low))) {
    [status, code, title] = [403, 'AI_KEY', 'Gemini API key problem'];
    error = 'Gemini rejected the API key (invalid, expired, restricted, or billing is disabled). Check GEMINI_API_KEY in your .env file and restart the server.';
  } else if (st === 503 || /overloaded|unavailable|high demand/.test(low)) {
    [status, code, title] = [503, 'AI_BUSY', 'Gemini is busy'];
    error = 'Gemini is overloaded right now. Please try again in a minute.';
  } else if (st === 404 || /model.*not found|not found.*model/.test(low)) {
    [status, code, title] = [502, 'AI_MODEL', 'Gemini model unavailable'];
    error = 'None of the configured Gemini models are available. Check GEMINI_MODEL in your .env file.';
  } else if (/safety|blocked|prohibited|recitation/.test(low)) {
    [status, code, title] = [422, 'AI_BLOCKED', 'Document was blocked'];
    error = 'Gemini refused to read this document. Try a clearer copy or paste the circular text instead.';
  } else if (st === 400 || /invalid argument|unsupported|too many pages|exceeds|payload|request entity/.test(low)) {
    [status, code, title] = [422, 'AI_BAD_FILE', 'File could not be processed'];
    error = 'Gemini could not process this file (it may be corrupted, password-protected, or too large). Try another copy, or paste the text.';
  } else if (/timeout|timed out|etimedout|deadline|aborted|econnreset|fetch failed|enotfound|econnrefused/.test(low)) {
    [status, code, title] = [504, 'TIMEOUT', 'Request timed out'];
    error = 'The connection timed out before the task finished. Check your internet and try again.';
  }

  console.error(`[${code}] ${fallbackMessage} ::`, raw || err);
  res.status(status).json({ error, title, code });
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
      description: 'Exact issuing ministry, office, directorate, bank, authority, or company name printed in the circular header (e.g. "Office under Prime Minister\'s Office" or the exact agency name printed). Do not invent an agency name if masked/generic.',
    },
    postName: {
      type: 'string',
      description: 'Exact title of serial 1 (or the single advertised job post). Keep official Bangla or English post title faithfully.',
    },
    circularRef: {
      type: 'string',
      description: 'Official circular/memo/advertisement reference number (e.g. "ডিএ-১৭৪০/২৬ (১২×৮)" -> "DA-1740/26 (12x8)" or exact printed digits/ref), or empty string if absent.',
    },
    grade: {
      type: 'string',
      description: 'EXACT pay grade printed on the page for the primary post (e.g., "Grade-9", "Grade-13", "Grade-20", "BPS-17"). Read directly from pixels — never guess from job title.',
    },
    salary: {
      type: 'string',
      description: 'EXACT pay scale / monthly salary range PRINTED IN THIS DOCUMENT for the primary post (e.g., "BDT 44,000 - 105,900"). Convert Bangla digits to ASCII. CRITICAL: Read ONLY the numbers printed in this PDF (Pay Scale 2026, 2015, etc.) — NEVER substitute memorized old Pay Scale figures!',
    },
    vacancies: {
      type: 'string',
      description: 'Exact vacancy count for the primary post in ASCII digits (convert Bangla ০-৯ -> 0-9, strip leading zeros, e.g. "১৫৮" -> "158", "০১" -> "1").',
    },
    startDate: {
      type: 'string',
      description: 'ONLINE APPLICATION starting date & time (Bangladesh time) in "YYYY-MM-DD HH:mm" 24-hour format whenever a time is printed (e.g., "০৩/১২/২০২৬ খ্রিঃ রাত ৮:০০ ঘটিকা" -> "2026-12-03 20:00", "সকাল ১০:০০" -> "10:00", "বিকাল ৫:০০" -> "17:00"). If NO time is printed, use "YYYY-MM-DD". Convert Bangla digits (০-৯) and DD/MM/YYYY. NEVER use circular memo/publication date or age cutoff date ("বয়স গণনার তারিখ"). Empty string if absent.',
    },
    endDate: {
      type: 'string',
      description: 'ONLINE APPLICATION FINAL submission closing date & time (Bangladesh time) in "YYYY-MM-DD HH:mm" 24-hour format whenever a time is printed (e.g., "২৩/১২/২০২৬ খ্রিঃ রাত ৮:০০ ঘটিকা" -> "2026-12-23 20:00", "বিকাল ৫:০০" -> "17:00", "রাত ১১:৫৯" -> "23:59"). If NO time is printed, use "YYYY-MM-DD". NEVER use the +72-hour post-submission fee payment deadline, age cutoff date, publication date, or exam date. Empty string if absent.',
    },
    qualifications: {
      type: 'string',
      description: 'Complete authentic qualification requirements for the primary post: degree/subject, minimum division/CGPA, computer/typing WPM, physical height/chest, license, experience, and departmental age relaxation if applicable.',
    },
    ageLimit: {
      type: 'string',
      description: 'Exact general age limit, age calculation cutoff date, and any departmental/quota relaxation printed (e.g., "18-32 years as of 2026-11-01; departmental relaxation per govt circular"). Empty string if absent.',
    },
    applicationFee: {
      type: 'string',
      description: 'Exact application fee and payment method for the primary post (e.g., "BDT 200 + VAT/charge via Teletalk SMS to 16222"), mapped accurately from the circular fee clause. Empty string if absent.',
    },
    applyUrl: {
      type: 'string',
      description: 'Exact official online application portal URL printed in the circular (e.g. "http://ndr.teletalk.com.bd"). Empty string if absent.',
    },
    admitCardHint: {
      type: 'string',
      description: 'Concise structured notes capturing ONLY authentic circular details NOT stored in other fields: the separate 72-hour fee payment deadline date & time if different (e.g., "Fee deadline for submitted applicants: 2026-12-26 20:00 (8:00 PM BST)"), SMS payment format/prefix (e.g., "NDR <User ID> to 16222"), and admit card/exam notice instructions.',
    },
    additionalPosts: {
      type: 'array',
      description: 'EVERY SINGLE job post row listed across ALL pages and ALL columns (left column AND right column!) of the circular table, strictly ordered by serial number (1, 2, 3, ..., N). Do NOT omit, merge, or summarize any row. Include post 1 here as well when there are 2 or more positions.',
      items: {
        type: 'object',
        properties: {
          serialNo: {
            type: 'string',
            description: 'Exact table serial number ("ক্রমিক নং") converted to ASCII digits (e.g., "1", "2", ..., "17").',
          },
          postName: {
            type: 'string',
            description: 'Exact post title printed in this table row (keep official Bangla title faithfully, or English if printed in English).',
          },
          grade: {
            type: 'string',
            description: 'EXACT printed pay grade for this row (e.g., "Grade-9", "Grade-17", "Grade-20"). Read pixel-by-pixel from THIS row.',
          },
          salary: {
            type: 'string',
            description: 'EXACT printed pay scale / salary range for THIS row converted to ASCII digits (e.g., "BDT 44,000 - 105,900"). NEVER substitute memorized 2015 Pay Scale numbers!',
          },
          vacancies: {
            type: 'string',
            description: 'EXACT vacancy count for THIS row converted to ASCII digits (strip leading zeros, e.g., "১৫৮" -> "158", "৯০" -> "90", "২৮৮" -> "288", "০১" -> "1").',
          },
          qualifications: {
            type: 'string',
            description: 'Complete authentic requirements printed ONLY in THIS row: education, subject, division/CGPA, computer/typing speed (English/Bangla WPM), shorthand/Morse speed, height/chest measurements, driving/motorcycle license, work experience, and row-specific departmental age relaxation.',
          },
          applicationFee: {
            type: 'string',
            description: 'EXACT fee applicable to THIS row\'s serialNo according to the circular\'s fee clause (e.g., if serial 1-4 is BDT 200, serial 5-13 is BDT 100, serial 14-17 is BDT 50, map the matching tier + payment method to each row individually).',
          },
        },
        required: ['serialNo', 'postName', 'grade', 'salary', 'vacancies', 'qualifications', 'applicationFee'],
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

function extractNormalizedTime24h(text: string): string | null {
  // Check Bangla time-of-day cues & English AM/PM around HH:mm
  const banglaWordMatch = text.match(
    /(ভোর|সকাল|দুপুর|বিকাল|বিকেল|সন্ধ্যা|রাত|রাত্রি|অপরাহ্ণ|পূর্বাহ্ণ)?\s*(\d{1,2})\s*[:.]\s*(\d{2})\s*(?:ঘটিকা|টা|টার)?/i
  );
  const ampmMatch = text.match(/\b(\d{1,2})\s*[:.]\s*(\d{2})(?::\d{2})?\s*(am|pm)\b/i);

  if (ampmMatch) {
    let hour = Number(ampmMatch[1]);
    const minute = Number(ampmMatch[2]);
    const period = ampmMatch[3].toLowerCase();
    if (hour >= 1 && hour <= 12 && minute >= 0 && minute <= 59) {
      if (period === 'am') {
        hour = hour === 12 ? 0 : hour;
      } else {
        hour = hour === 12 ? 12 : hour + 12;
      }
      return `${pad2(hour)}:${pad2(minute)}`;
    }
  }

  // Standalone ISO / 24h time like "2026-12-23 20:00" or "2026-12-23T20:00:00"
  const isoTimeMatch = text.match(/(?:T|\s)(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*(?:BST|GMT\+6|\+06:00))?/i);
  if (banglaWordMatch && banglaWordMatch[1]) {
    const cue = banglaWordMatch[1].trim();
    let hour = Number(banglaWordMatch[2]);
    const minute = Number(banglaWordMatch[3]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      if (hour <= 12) {
        if (cue === 'রাত' || cue === 'রাত্রি') {
          if (hour === 12) hour = 0; // midnight
          else if (hour >= 6 && hour <= 11) hour += 12;
        } else if (cue === 'বিকাল' || cue === 'বিকেল' || cue === 'সন্ধ্যা' || cue === 'অপরাহ্ণ') {
          if (hour >= 1 && hour <= 11) hour += 12;
        } else if (cue === 'দুপুর') {
          if (hour >= 1 && hour <= 5) hour += 12;
        } else if (cue === 'ভোর' || cue === 'সকাল' || cue === 'পূর্বাহ্ণ') {
          if (hour === 12) hour = 0;
        }
      }
      return `${pad2(hour)}:${pad2(minute)}`;
    }
  }

  if (isoTimeMatch) {
    const hour = Number(isoTimeMatch[1]);
    const minute = Number(isoTimeMatch[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return `${pad2(hour)}:${pad2(minute)}`;
    }
  }

  return null;
}

function normalizeIsoDateTime(raw: unknown): string {
  const cleaned = toAsciiDigits(sanitizeString(raw)).replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  let isoDate = '';

  // Already YYYY-MM-DD (optionally followed by T or space + time text)
  const ymd = cleaned.match(/\b(20\d{2}|19\d{2})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/);
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const d = Number(ymd[3]);
    if (isValidYmd(y, m, d)) isoDate = `${y}-${pad2(m)}-${pad2(d)}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY (standard in Bangladesh circulars)
  if (!isoDate) {
    const dmy = cleaned.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2}|19\d{2})\b/);
    if (dmy) {
      const first = Number(dmy[1]);
      const second = Number(dmy[2]);
      const year = Number(dmy[3]);
      if (isValidYmd(year, second, first)) {
        isoDate = `${year}-${pad2(second)}-${pad2(first)}`;
      } else if (isValidYmd(year, first, second)) {
        isoDate = `${year}-${pad2(first)}-${pad2(second)}`;
      }
    }
  }

  // "15 December 2026" or "১৫ ডিসেম্বর ২০২৬"
  if (!isoDate) {
    const dayMonthYear = cleaned.match(/(\d{1,2})\s+([^\d\s]+)\s+(20\d{2}|19\d{2})/);
    if (dayMonthYear) {
      const d = Number(dayMonthYear[1]);
      const mToken = dayMonthYear[2].toLowerCase().replace(/\.$/, '');
      const y = Number(dayMonthYear[3]);
      const mm = MONTH_NAME_MAP[mToken];
      if (mm && isValidYmd(y, Number(mm), d)) {
        isoDate = `${y}-${mm}-${pad2(d)}`;
      }
    }
  }

  // "December 15 2026"
  if (!isoDate) {
    const monthDayYear = cleaned.match(/([^\d\s]+)\s+(\d{1,2})\s+(20\d{2}|19\d{2})/);
    if (monthDayYear) {
      const mToken = monthDayYear[1].toLowerCase().replace(/\.$/, '');
      const d = Number(monthDayYear[2]);
      const y = Number(monthDayYear[3]);
      const mm = MONTH_NAME_MAP[mToken];
      if (mm && isValidYmd(y, Number(mm), d)) {
        isoDate = `${y}-${mm}-${pad2(d)}`;
      }
    }
  }

  if (!isoDate) {
    return sanitizeString(raw);
  }

  const time24 = extractNormalizedTime24h(cleaned);
  return time24 ? `${isoDate} ${time24}` : isoDate;
}

function normalizeSerialNo(raw: unknown): string {
  const ascii = toAsciiDigits(sanitizeString(raw)).replace(/[^\d]/g, '');
  if (!ascii) return '';
  return String(Number(ascii));
}

function normalizeVacancies(raw: unknown): string {
  const ascii = toAsciiDigits(sanitizeString(raw));
  if (!ascii) return '';
  const digits = ascii.match(/\d+/);
  if (!digits) return ascii;
  return String(Number(digits[0]));
}

function normalizeGrade(raw: unknown): string {
  const ascii = toAsciiDigits(sanitizeString(raw)).replace(/\s+/g, ' ').trim();
  if (!ascii) return '';
  const match = ascii.match(/(?:গ্রেড|grade)\s*[-:.]?\s*(\d{1,2})/i);
  if (match) return `Grade-${Number(match[1])}`;
  return ascii;
}

function formatNumberWithCommas(digits: string): string {
  const num = Number(digits.replace(/,/g, ''));
  if (!Number.isFinite(num) || num <= 0) return digits;
  return num.toLocaleString('en-US');
}

function normalizeSalary(raw: unknown): string {
  const ascii = toAsciiDigits(sanitizeString(raw))
    .replace(/\/-/g, '')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (!ascii) return '';

  // Match explicit pay scale range like "44000-105900" or "BDT 22,000 - 53,060"
  const rangeMatch = ascii.match(/(\d[\d,]{3,7})\s*-\s*(\d[\d,]{3,7})/);
  if (rangeMatch) {
    const low = formatNumberWithCommas(rangeMatch[1]);
    const high = formatNumberWithCommas(rangeMatch[2]);
    if (/\b(?:USD|EUR|GBP|INR)\b/i.test(ascii)) {
      return ascii;
    }
    return `BDT ${low} - ${high}`;
  }

  return ascii;
}

function normalizeFeeText(raw: unknown): string {
  return toAsciiDigits(sanitizeString(raw)).replace(/\/-/g, '').replace(/\s+/g, ' ').trim();
}

function normalizeExtractedResult(raw: any, fallbackUrl: string) {
  const mappedPosts = Array.isArray(raw?.additionalPosts)
    ? raw.additionalPosts
        .filter((p: any) => p && typeof p.postName === 'string' && p.postName.trim())
        .slice(0, 80)
        .map((p: any) => ({
          serialNo: normalizeSerialNo(p.serialNo),
          postName: sanitizeString(p.postName),
          grade: normalizeGrade(p.grade),
          salary: normalizeSalary(p.salary),
          vacancies: normalizeVacancies(p.vacancies),
          qualifications: sanitizeString(p.qualifications),
          applicationFee: normalizeFeeText(p.applicationFee),
        }))
    : [];

  // Keep rows in strict table serial order when serial numbers are provided
  const hasAnySerial = mappedPosts.some((p: any) => p.serialNo);
  const additionalPosts = hasAnySerial
    ? [...mappedPosts].sort((a: any, b: any) => {
        const na = Number(a.serialNo) || Number.MAX_SAFE_INTEGER;
        const nb = Number(b.serialNo) || Number.MAX_SAFE_INTEGER;
        return na - nb;
      })
    : mappedPosts;

  return {
    organization: sanitizeString(raw?.organization),
    postName: sanitizeString(raw?.postName),
    circularRef: toAsciiDigits(sanitizeString(raw?.circularRef)),
    grade: normalizeGrade(raw?.grade),
    salary: normalizeSalary(raw?.salary),
    vacancies: normalizeVacancies(raw?.vacancies),
    startDate: normalizeIsoDateTime(raw?.startDate),
    endDate: normalizeIsoDateTime(raw?.endDate),
    qualifications: sanitizeString(raw?.qualifications),
    ageLimit: toAsciiDigits(sanitizeString(raw?.ageLimit)),
    applicationFee: normalizeFeeText(raw?.applicationFee),
    applyUrl: sanitizeString(raw?.applyUrl) || fallbackUrl,
    admitCardHint: toAsciiDigits(sanitizeString(raw?.admitCardHint)),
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
      sendApiError(res, err, 'Could not load PDF preview.');
    }
  });

  app.post('/api/extract-circular', verifyBearerToken, async (req: Request, res: Response) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({ error: 'Gemini API key is not configured. Add GEMINI_API_KEY to your .env file and restart the server.', title: 'Gemini API key missing', code: 'AI_KEY' });
      return;
    }

    try {
      const { pdfBase64, mimeType, pdfUrl, rawText, sourceUrl } = req.body ?? {};
      const cleanedSourceUrl = typeof sourceUrl === 'string' && /^https?:\/\//i.test(sourceUrl.trim()) ? sourceUrl.trim() : '';

      const systemInstruction = `You are a high-precision OCR and structured data extraction specialist for Bangladesh government (Teletalk, PSC, Ministries, Directorates, Armed Forces, Banks) and private recruitment circulars (Bangla & English, including multi-column scanned PDFs).

ABSOLUTE AUTHENTICITY & ZERO-HALLUCINATION RULES:
1. READ ONLY WHAT IS VISUALLY PRINTED IN THIS DOCUMENT. NEVER substitute memorized knowledge from older pay scales! For example, Bangladesh Pay Scale 2026 uses MUCH higher salaries (e.g., Grade-9 can be 44,000-105,900, Grade-10 can be 32,000-77,300, Grade-20 can be 20,000-48,400) than the old Pay Scale 2015 (22,000-53,060 / 16,000-38,600 / 8,250-20,010). ALWAYS copy the exact printed salary digits pixel-by-pixel from the PDF.
2. SCAN EVERY COLUMN AND EVERY PAGE COMPLETELY. Newspaper/government circulars often use 2-column or multi-column tables (e.g., serial 1-11 in the left column, serial 12-17 in the right column, conditions/terms below the right column). Walk through EVERY serial number from 1 up to the highest serial number N without skipping, merging, or summarizing any row.
3. BANGLA NUMERAL PRECISION (০-৯ -> 0-9): Carefully distinguish visually similar Bangla digits in small print:
   - ০ (0) vs ৪ (4) vs ৮ (8) vs ৬ (6)
   - ১ (1) vs ২ (2) vs ৭ (7) vs ৯ (9)
   - ৩ (3) vs ৫ (5) vs ৬ (6) vs ৮ (8)
   Verify EVERY digit of: serialNo, grade, salary scale, vacancies, dates, circular memo number, fee amounts, age limit, and SMS shortcodes. Convert numeric fields (vacancies, grade number, salary figures, dates, fees, serialNo) to standard ASCII digits (0-9).
4. POST-SPECIFIC FAITHFULNESS: Each row in additionalPosts must contain ONLY the data belonging to that exact serial number (ক্রমিক নং):
   - Keep the official post title intact (e.g. exact Bangla title as printed, without inventing translations that change meaning).
   - Format grade as "Grade-X" matching the printed grade number.
   - Format salary as "BDT MIN - MAX" using the EXACT printed scale digits (never drop or invent a digit).
   - Include ALL qualifications specific to that row: degree & subject, division/CGPA, computer literacy, English/Bangla typing/shorthand/Morse WPM, physical height & chest measurements, driving/motorcycle license requirements, required years of experience, and row-specific departmental age relaxation.
5. SERIAL-RANGE APPLICATION FEE MAPPING: In the Terms/Conditions section ("শর্তাবলী"), fees are often defined by serial number ranges (e.g., serial 1-4: BDT 200 + VAT/charge; serial 5-13: BDT 100 + VAT/charge; serial 14-17: BDT 50 + VAT/charge via Teletalk SMS to 16222). Compute and write the EXACT matching fee + payment method onto EVERY individual post inside additionalPosts based on its serialNo.
6. STRICT DATE & TIME DISAMBIGUATION (BANGLADESH STANDARD TIME, 24-HOUR):
   - startDate ("YYYY-MM-DD HH:mm" or "YYYY-MM-DD" if no time printed): ONLY the ONLINE APPLICATION submission start date AND exact time ("আবেদনপত্র দাখিল ও পরীক্ষার ফি জমাদান শুরুর তারিখ ও সময়").
   - endDate ("YYYY-MM-DD HH:mm" or "YYYY-MM-DD" if no time printed): ONLY the ONLINE APPLICATION final submission deadline date AND exact time ("আবেদনপত্র জমাদানের শেষ তারিখ ও সময়").
   - Convert Bangla time-of-day words accurately to 24-hour BST:
     * সকাল / ভোর (morning): সকাল ১০:০০ -> 10:00
     * দুপুর (noon): দুপুর ১২:০০ -> 12:00, দুপুর ২:০০ -> 14:00
     * বিকাল / বিকেল / সন্ধ্যা (afternoon/evening): বিকাল ৫:০০ -> 17:00, সন্ধ্যা ৬:৩০ -> 18:30
     * রাত (night): রাত ৮:০০ ঘটিকা -> 20:00, রাত ১১:৫৯ -> 23:59, রাত ১২:০০ -> 00:00
   - Example: "০৩/১২/২০২৬ খ্রিঃ রাত ৮:০০ ঘটিকা" -> "2026-12-03 20:00"; "২৩/১২/২০২৬ খ্রিঃ রাত ৮:০০ ঘটিকা" -> "2026-12-23 20:00".
   - NEVER use: circular memo/publication date, age-calculation cutoff date ("বয়স গণনার তারিখ"), Finance Ministry circular reference dates, exam date, OR the post-submission +72-hour fee payment deadline as startDate/endDate!
   - Put the separate +72-hour fee payment deadline (with its date & time, e.g., "Fee deadline for submitted applicants: 2026-12-26 20:00"), Teletalk SMS syntax/prefix, and admit card note inside admitCardHint.
7. EMPTY OVER GUESSED: If any field is genuinely unreadable or absent from the document, return an empty string "". Never fabricate URLs, grades, dates, times, salaries, or counts.

MANDATORY INTERNAL SELF-CHECK BEFORE RETURNING JSON:
- Does additionalPosts.length equal the highest serial number printed in the circular table (no missing rows between 1 and N)?
- Are serialNo values strictly sequential (1, 2, ..., N)?
- Did you read EVERY grade and salary directly from the printed PDF instead of recalling Pay Scale 2015?
- Does every post's applicationFee match the circular's serial-range fee clause?
- Are startDate and endDate strictly DD/MM/YYYY -> "YYYY-MM-DD HH:mm" (24-hour BST, or "YYYY-MM-DD" only if no time is printed) from the online application schedule (not age cutoff or +72h fee deadline), with startDate <= endDate?`;

      const instructionPrompt =
        'Extract ALL job circular details faithfully and completely from the attached recruitment circular. ' +
        'Check EVERY page and EVERY column (both left and right table columns + bottom terms/conditions). ' +
        'Read all Bangla digits (০-৯) carefully pixel-by-pixel and convert numbers (serialNo, vacancies, grade, salary, fees, dates, times) to ASCII digits (0-9). ' +
        'CRITICAL: Do NOT substitute memorized old 2015 Pay Scale salaries—use ONLY the exact pay scale numbers printed inside this document (e.g. Pay Scale 2026 if printed). ' +
        'Map the serial-range application fee ("ক্রমিক নং X হতে Y") individually onto every matching post in additionalPosts. ' +
        'Keep each post\'s exact official title, grade, salary, vacancy count, and complete row-specific qualifications (education, typing/shorthand/Morse WPM, height/chest, license, experience, departmental age relaxation). ' +
        'Double-check startDate and endDate INCLUDING exact 24-hour BST time ("YYYY-MM-DD HH:mm", e.g. রাত ৮:০০ -> 20:00, বিকাল ৫:০০ -> 17:00, সকাল ১০:০০ -> 10:00) from the online application schedule only (never age cutoff date, publication/memo date, or +72-hour fee window), and put the separate +72h fee deadline (date & time), SMS instructions, and admit card notes into admitCardHint. ' +
        'List EVERY single advertised post (serial 1 through N) in additionalPosts in ascending serialNo order without skipping a single row.';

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

      const primaryModel = (process.env.GEMINI_MODEL || process.env.MODEL || '').trim() || 'gemini-helium';
      const fallbackModels = Array.from(
        new Set([primaryModel, 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'])
      );

      let interaction: any = null;
      let lastErr: any = null;

      for (const candidateModel of fallbackModels) {
        const startedAt = Date.now();
        try {
          const thinkingLevel =
            candidateModel === 'gemini-helium' || candidateModel === 'gemini-4-hydrogen'
              ? 'high'
              : 'medium';
          console.log(`[extract] trying ${candidateModel} (thinking: ${thinkingLevel})...`);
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
              thinking_level: thinkingLevel,
            },
            store: false,
          });
          console.log(`[extract] ${candidateModel} done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
          lastErr = null;
          break;
        } catch (modelErr: any) {
          console.warn(`[extract] ${candidateModel} failed after ${((Date.now() - startedAt) / 1000).toFixed(1)}s: ${modelErr?.status || ''} ${String(modelErr?.message || '').slice(0, 160)}`);
          lastErr = modelErr;
          const status = Number(modelErr?.status) || 0;
          const errMsg = String(modelErr?.message || '').toLowerCase();
          const isRetryableQuota =
            status === 429 ||
            status === 503 ||
            status === 404 ||
            errMsg.includes('quota') ||
            errMsg.includes('rate limit') ||
            errMsg.includes('resource_exhausted') ||
            errMsg.includes('overloaded') ||
            errMsg.includes('not found');
          if (!isRetryableQuota || candidateModel === fallbackModels[fallbackModels.length - 1]) {
            throw modelErr;
          }
          // Continue to next free fallback model
        }
      }

      if (!interaction && lastErr) {
        throw lastErr;
      }

      const outputText = interaction?.output_text?.trim();
      if (!outputText) {
        res.status(502).json({ error: 'Could not extract fields from that circular. Please try another copy or paste the text.', title: 'Nothing could be read', code: 'AI_EMPTY' });
        return;
      }

      const unfenced = outputText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      let parsed: any;
      try {
        parsed = JSON.parse(unfenced);
      } catch {
        const jsonMatch = unfenced.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
          res.status(502).json({ error: 'The extractor returned an unreadable response. Please retry.', title: 'Nothing could be read', code: 'AI_EMPTY' });
          return;
        }
        parsed = JSON.parse(jsonMatch[0]);
      }

      const normalized = normalizeExtractedResult(parsed, fallbackUrl);
      res.json({ extracted: normalized });
    } catch (err: any) {
      sendApiError(res, err, 'Failed to extract circular details.');
    }
  });

  const APPLICANT_COPY_SCHEMA = {
    type: 'object',
    properties: {
      documentType: {
        type: 'string',
        enum: ['applicant_unpaid', 'applicant_paid', 'admit_card', 'unknown'],
        description: 'Classify the uploaded PDF: "applicant_unpaid" if header/badge shows Applicant\'s Copy [UNPAID] or asks to pay fee via SMS, "applicant_paid" if [PAID], "admit_card" if Admit Card / Entrance Card, else "unknown".',
      },
      organization: {
        type: 'string',
        description: 'Issuing ministry/office/directorate/bank/authority name printed in the header.',
      },
      postName: {
        type: 'string',
        description: 'Exact "Name of the Post" printed in the document (e.g., "Computer Operator [কম্পিউটার অপারেটর]").',
      },
      postNameEnglish: {
        type: 'string',
        description: 'English post title as printed, OR standard English translation of the Bangla post title (e.g., "Computer Operator" for "কম্পিউটার অপারেটর") for cross-checking.',
      },
      postNameBangla: {
        type: 'string',
        description: 'Bangla post title as printed, OR standard Bangla equivalent of the English post title (e.g., "কম্পিউটার অপারেটর" for "Computer Operator") for cross-checking.',
      },
      circularRef: {
        type: 'string',
        description: 'Ref. No. / Memo / Dated line printed on the applicant copy or admit card, else empty string.',
      },
      userId: {
        type: 'string',
        description: 'Exact Applicant User ID (e.g., "ZKGW2VDL") printed in Basic Information or SMS payment instructions.',
      },
      paymentStatus: {
        type: 'string',
        enum: ['Unpaid', 'Pending', 'Paid', 'Unknown'],
        description: '"Unpaid" for [UNPAID] copy awaiting payment, "Paid" for [PAID] copy or Admit Card, else "Unknown".',
      },
      appliedAt: {
        type: 'string',
        description: 'Only an explicit application SUBMISSION time if one is printed. Do NOT put the "pay the application fee within <time>" deadline or a PDF download time here (leave empty if unsure). Convert DD/MM/YYYY to YYYY-MM-DD and Bangla digits to ASCII.',
      },
      feeDeadline: {
        type: 'string',
        description: 'The time after "pay the application fee within" in the SMS instructions (e.g., "2026-12-26 15:09:48"). This is the END of the 72-hour payment window, not the apply time. Empty string if absent.',
      },
      paymentInstruction: {
        type: 'string',
        description: 'Concise SMS payment instruction with exact prefix, User ID, and shortcode (e.g., "1st SMS: NDR ZKGW2VDL to 16222; 2nd SMS: NDR YES <PIN> to 16222"), else empty string.',
      },
      examDateHint: {
        type: 'string',
        description: 'For an Admit Card: exam date, time, center, and roll number. Empty string for Applicant Copies.',
      },
      applicantName: {
        type: 'string',
        description: 'Applicant full name printed on the document, else empty string.',
      },
    },
    required: [
      'documentType',
      'organization',
      'postName',
      'postNameEnglish',
      'postNameBangla',
      'circularRef',
      'userId',
      'paymentStatus',
      'appliedAt',
      'feeDeadline',
      'paymentInstruction',
      'examDateHint',
      'applicantName',
    ],
  };

  function normalizeBstTimestamp(raw: unknown): string {
    const cleaned = toAsciiDigits(sanitizeString(raw)).replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';

    // Already ISO-ish with optional offset
    const isoFull = cleaned.match(
      /(\d{4})-(\d{2})-(\d{2})[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?/
    );
    if (isoFull) {
      const [, y, m, d, hh, mm, ss = '00', tz] = isoFull;
      if (isValidYmd(Number(y), Number(m), Number(d))) {
        const offset = tz || '+06:00';
        return `${y}-${m}-${d}T${pad2(Number(hh))}:${mm}:${ss}${offset}`;
      }
    }

    // DD/MM/YYYY HH:mm:ss (Teletalk footer: "Download on: 23/12/2026 15:09:48")
    const dmyTime = cleaned.match(
      /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/
    );
    if (dmyTime) {
      const first = Number(dmyTime[1]);
      const second = Number(dmyTime[2]);
      const year = Number(dmyTime[3]);
      const hh = Number(dmyTime[4]);
      const mm = dmyTime[5];
      const ss = dmyTime[6] || '00';
      if (isValidYmd(year, second, first)) {
        return `${year}-${pad2(second)}-${pad2(first)}T${pad2(hh)}:${mm}:${ss}+06:00`;
      }
      if (isValidYmd(year, first, second)) {
        return `${year}-${pad2(first)}-${pad2(second)}T${pad2(hh)}:${mm}:${ss}+06:00`;
      }
    }

    return normalizeIsoDateTime(cleaned);
  }

  app.post('/api/extract-applicant-copy', verifyBearerToken, async (req: Request, res: Response) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({ error: 'Gemini API key is not configured. Add GEMINI_API_KEY to your .env file and restart the server.', title: 'Gemini API key missing', code: 'AI_KEY' });
      return;
    }

    try {
      const { pdfBase64, mimeType } = req.body ?? {};
      if (typeof pdfBase64 !== 'string' || !pdfBase64.trim()) {
        res.status(400).json({ error: 'Please upload an Applicant Copy or Admit Card PDF/image.' });
        return;
      }

      const normalizedMime = typeof mimeType === 'string' ? mimeType.toLowerCase().trim() : 'application/pdf';
      const effectiveMime = normalizedMime === 'image/jpg' ? 'image/jpeg' : normalizedMime;
      if (!ALLOWED_MIME_TYPES.has(effectiveMime)) {
        res.status(400).json({ error: 'Please upload a PDF, PNG, JPG, or WEBP file.' });
        return;
      }

      const strippedBase64 = pdfBase64.replace(/^data:[^;]+;base64,/, '');
      const approxBytes = Math.ceil((strippedBase64.length * 3) / 4);
      if (approxBytes > MAX_PDF_BYTES) {
        res.status(400).json({ error: 'Uploaded file is too large. Maximum size is 14 MB.' });
        return;
      }

      const systemInstruction =
        'You are a precision document reader for Bangladesh government Teletalk & bank job Applicant Copies ([UNPAID] or [PAID]) and Admit Cards. ' +
        'Extract ONLY exact factual values visibly printed in the document. ' +
        'Always read the exact User ID letter-by-letter (e.g., ZKGW2VDL), the exact post name (splitting English and Bangla parts when both appear), ' +
        'the payment badge ([UNPAID] vs [PAID] vs Admit Card), the time printed after "pay the application fee within" as feeDeadline (this is the END of the 72-hour payment window, never the apply time), ' +
        'any explicitly printed application submission time as appliedAt (leave empty otherwise), and the SMS payment instruction. Convert Bangla digits (০-৯) to ASCII (0-9). Leave absent fields empty.';

      const inputParts: any[] = [
        {
          type: effectiveMime === 'application/pdf' ? 'document' : 'image',
          mime_type: effectiveMime,
          data: strippedBase64,
        },
        {
          type: 'text',
          text: 'Read this Applicant Copy or Admit Card carefully and extract documentType, organization, postName, postNameEnglish, postNameBangla, circularRef, userId, paymentStatus, appliedAt, feeDeadline, paymentInstruction, examDateHint, and applicantName.',
        },
      ];

      const primaryModel = (process.env.GEMINI_MODEL || process.env.MODEL || '').trim() || 'gemini-helium';
      const fallbackModels = Array.from(
        new Set([primaryModel, 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'])
      );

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
              schema: APPLICANT_COPY_SCHEMA,
            },
            generation_config: {
              thinking_level: 'medium',
            },
            store: false,
          });
          lastErr = null;
          break;
        } catch (modelErr: any) {
          lastErr = modelErr;
          const status = Number(modelErr?.status) || 0;
          const errMsg = String(modelErr?.message || '').toLowerCase();
          const retryable =
            status === 429 ||
            status === 503 ||
            status === 404 ||
            errMsg.includes('quota') ||
            errMsg.includes('rate limit') ||
            errMsg.includes('resource_exhausted') ||
            errMsg.includes('overloaded') ||
            errMsg.includes('not found');
          if (!retryable || candidateModel === fallbackModels[fallbackModels.length - 1]) {
            throw modelErr;
          }
        }
      }

      if (!interaction && lastErr) throw lastErr;

      const outputText = interaction?.output_text?.trim();
      if (!outputText) {
        res.status(502).json({ error: 'Could not read details from that document. You can still select the job manually.', title: 'Nothing could be read', code: 'AI_EMPTY' });
        return;
      }

      const unfenced = outputText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
      let parsed: any;
      try {
        parsed = JSON.parse(unfenced);
      } catch {
        const jsonMatch = unfenced.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
          res.status(502).json({ error: 'The document reader returned an unreadable response. Please retry.', title: 'Nothing could be read', code: 'AI_EMPTY' });
          return;
        }
        parsed = JSON.parse(jsonMatch[0]);
      }

      const docType = ['applicant_unpaid', 'applicant_paid', 'admit_card'].includes(parsed?.documentType)
        ? parsed.documentType
        : 'unknown';
      const payStatus = ['Unpaid', 'Pending', 'Paid'].includes(parsed?.paymentStatus)
        ? parsed.paymentStatus
        : 'Unknown';

      // The unpaid copy only prints the payment deadline (apply time + 72h), so derive the apply time from it.
      const feeDeadlineIso = normalizeBstTimestamp(parsed?.feeDeadline);
      const feeDeadlineMs = feeDeadlineIso ? Date.parse(feeDeadlineIso) : NaN;
      const derivedAppliedAt = Number.isNaN(feeDeadlineMs)
        ? ''
        : new Date(feeDeadlineMs - 72 * 60 * 60 * 1000 + 6 * 60 * 60 * 1000)
            .toISOString()
            .replace(/\.\d{3}Z$/, '+06:00');

      res.json({
        extracted: {
          documentType: docType,
          organization: sanitizeString(parsed?.organization),
          postName: sanitizeString(parsed?.postName),
          postNameEnglish: sanitizeString(parsed?.postNameEnglish),
          postNameBangla: sanitizeString(parsed?.postNameBangla),
          circularRef: toAsciiDigits(sanitizeString(parsed?.circularRef)),
          userId: toAsciiDigits(sanitizeString(parsed?.userId)).toUpperCase(),
          paymentStatus: payStatus,
          appliedAt: docType === 'applicant_unpaid' && derivedAppliedAt ? derivedAppliedAt : normalizeBstTimestamp(parsed?.appliedAt),
          feeDeadline: toAsciiDigits(sanitizeString(parsed?.feeDeadline)),
          paymentInstruction: toAsciiDigits(sanitizeString(parsed?.paymentInstruction)),
          examDateHint: toAsciiDigits(sanitizeString(parsed?.examDateHint)),
          applicantName: sanitizeString(parsed?.applicantName),
        },
      });
    } catch (err: any) {
      sendApiError(res, err, 'Failed to read Applicant Copy.');
    }
  });

  // Serve PDF.js CMap & standard font tables locally (zero external CDN needed for Bangla/CID PDFs)
  const pdfjsDir = path.resolve(__dirname, 'node_modules', 'pdfjs-dist');
  const cmapsDir = path.join(pdfjsDir, 'cmaps');
  // cmaps, standard_fonts, wasm (JPEG2000/JBIG2 scanned images) and iccs (color profiles)
  ['cmaps', 'standard_fonts', 'wasm', 'iccs'].forEach((dir) => {
    const full = path.join(pdfjsDir, dir);
    if (fs.existsSync(full)) {
      app.use(`/pdfjs/${dir}`, express.static(full, { maxAge: '7d' }));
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
      app.use(
        express.static(distPath, {
          setHeaders: (res, filePath) => {
            if (filePath.endsWith('.mjs')) {
              res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            }
          },
        })
      );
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
