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
const FETCH_TIMEOUT_MS = 90000;
const PDF_CACHE_TTL_MS = 3 * 60_000;
const PREVIEW_CHUNK_SIZE = 2_500_000;
const PREVIEW_SINGLE_RESPONSE_LIMIT = 3_500_000;
const RANGE_PARALLEL_THRESHOLD = 600_000;
const RANGE_TARGET_PART_BYTES = 650_000;
const MAX_PDF_CACHE_ENTRIES = 6;
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

// Used when the request does not name a model (or the chosen one is out of quota)
const DEFAULT_AI_MODELS = {
  gemini: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
  groq: ['qwen/qwen3.8-27b'],
};
// Groq vision: max 3 images and 4 MB of base64 per request
const GROQ_MAX_PAGES = 3;
const GROQ_MAX_IMAGE_BASE64 = 3_900_000;
const GROQ_PAGE_LONG_SIDE_PX = 2000;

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

async function downloadRangeSlice(
  url: string,
  rangeStart: number,
  rangeEnd: number,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<ArrayBuffer> {
  const sliceLen = rangeEnd - rangeStart + 1;
  const parts = Math.min(8, Math.max(1, Math.ceil(sliceLen / RANGE_TARGET_PART_BYTES)));
  const partSize = Math.ceil(sliceLen / parts);
  const ranges: Array<[number, number]> = [];
  for (let i = 0; i < parts; i++) {
    const start = rangeStart + i * partSize;
    if (start > rangeEnd) break;
    ranges.push([start, Math.min(rangeEnd, start + partSize - 1)]);
  }

  const buffers = await Promise.all(
    ranges.map(async ([start, end]) => {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: { ...headers, Range: `bytes=${start}-${end}` },
      });
      if (res.status !== 206) {
        throw new Error(`Range request returned ${res.status}`);
      }
      const ab = await res.arrayBuffer();
      const expected = end - start + 1;
      if (ab.byteLength !== expected) {
        throw new Error(`Incomplete range chunk (${ab.byteLength}/${expected})`);
      }
      return Buffer.from(ab);
    })
  );

  const joined = Buffer.concat(buffers);
  return joined.buffer.slice(joined.byteOffset, joined.byteOffset + joined.byteLength);
}

async function fetchRemoteChunk(
  initialUrl: string,
  start: number,
  end: number
): Promise<{ buffer: Buffer; totalBytes: number; mimeType: string }> {
  const safeUrl = await assertSafePublicUrl(initialUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/pdf,image/png,image/jpeg,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,bn;q=0.8',
      Referer: `${safeUrl.origin}/`,
    };
    const probe = await fetch(safeUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { ...headers, Range: 'bytes=0-0' },
    });
    if (probe.status !== 206) {
      throw new Error('Remote portal does not support range chunking.');
    }
    const contentRange = probe.headers.get('content-range') || '';
    const totalMatch = contentRange.match(/\/(\d+)$/);
    const totalBytes = totalMatch ? Number(totalMatch[1]) : 0;
    const mimeType = (probe.headers.get('content-type') || 'application/pdf').split(';')[0].trim().toLowerCase();
    void probe.body?.cancel();
    if (!totalBytes || totalBytes > MAX_PDF_BYTES) {
      throw new Error('Invalid remote PDF size.');
    }
    if (start >= totalBytes) {
      throw new Error('Requested PDF chunk is out of range.');
    }
    const safeEnd = Math.min(totalBytes - 1, end);
    const ab = await downloadRangeSlice(safeUrl.toString(), start, safeEnd, headers, controller.signal);
    return { buffer: Buffer.from(ab), totalBytes, mimeType };
  } finally {
    clearTimeout(timer);
  }
}

async function downloadCircularOnce(initialUrl: string): Promise<CachedCircularFile> {
  let currentUrl = initialUrl;
  const maxRedirects = 4;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const safeUrl = await assertSafePublicUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    let response: globalThis.Response | null = null;
    const baseHeaders: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/pdf,image/png,image/jpeg,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,bn;q=0.8',
    };
    const headerAttempts: Array<Record<string, string>> = [
      { ...baseHeaders, Referer: `${safeUrl.origin}/` },
      baseHeaders,
    ];
    let lastFetchErr: any = null;
    let usedHeaders: Record<string, string> = baseHeaders;
    for (const headers of headerAttempts) {
      try {
        response = await fetch(safeUrl.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers,
        });
        usedHeaders = headers;
        break;
      } catch (err: any) {
        lastFetchErr = err;
        if (isAbortError(err)) break;
      }
    }
    if (!response) {
      clearTimeout(timer);
      if (isAbortError(lastFetchErr)) {
        throw new Error(
          'The portal took too long to respond while downloading this PDF. Download it in your browser and use Upload PDF instead.'
        );
      }
      throw new Error(
        `Could not connect to ${safeUrl.hostname} (it may block server downloads or be temporarily unreachable). Open the PDF in your browser to download it, then use Upload PDF.`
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
    const contentLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
    if (contentLength > MAX_PDF_BYTES) {
      clearTimeout(timer);
      void response.body?.cancel();
      throw new Error('The linked file is larger than 14 MB. Please upload a smaller PDF.');
    }

    const acceptRanges = (response.headers.get('accept-ranges') || '').toLowerCase();
    const headerTypeRaw = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

    // Many BD government portals (e.g. Teletalk nginx) throttle each TCP connection to ~70 KB/s.
    // Downloading in parallel HTTP Range chunks finishes a 5 MB PDF ~6x faster.
    let arrayBuf: ArrayBuffer | null = null;
    if (acceptRanges === 'bytes' && contentLength >= RANGE_PARALLEL_THRESHOLD && !headerTypeRaw.startsWith('text/html')) {
      try {
        void response.body?.cancel();
        arrayBuf = await downloadRangeSlice(safeUrl.toString(), 0, contentLength - 1, usedHeaders, controller.signal);
      } catch {
        arrayBuf = null;
      }
    }

    if (!arrayBuf) {
      if (acceptRanges === 'bytes' && contentLength >= RANGE_PARALLEL_THRESHOLD && !headerTypeRaw.startsWith('text/html')) {
        // Re-fetch cleanly if the cancelled stream fell back from Range mode
        const fallbackRes = await fetch(safeUrl.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: baseHeaders,
        });
        if (!fallbackRes.ok) {
          clearTimeout(timer);
          throw new Error(
            `The portal returned status ${fallbackRes.status} for that link. Try downloading and uploading the PDF directly.`
          );
        }
        try {
          arrayBuf = await fallbackRes.arrayBuffer();
        } catch (err: any) {
          clearTimeout(timer);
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
      } else {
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
      }
    } else {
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
      const setCookie = response.headers.get('set-cookie') || '';
      const headText = buffer.subarray(0, 2048).toString('utf8');
      const isBotBlock =
        /request rejected|support id is|cf-chl|challenge-platform|just a moment/i.test(headText) ||
        /\bTS[0-9a-f]{8}=/i.test(setCookie);
      if (isBotBlock) {
        throw new Error(
          `${safeUrl.hostname} uses browser/bot verification that blocks server PDF downloads. Open the PDF in your browser, download it, and use Upload PDF instead.`
        );
      }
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
      // already a user-friendly message
      if (e && typeof e === 'object') e.friendly = { status: 400, code: 'SOURCE', title: 'Could not get the PDF from that link' };
      throw e;
    } finally {
      inFlightPdfFetches.delete(key);
    }
  })();

  inFlightPdfFetches.set(key, fetchPromise);
  return fetchPromise;
}

/**
 * Turns any AI / download / parsing failure into one clear JSON body:
 * { error: <what happened + what to do>, title: <short heading>, code: <machine code> }.
 * Raw provider errors are only logged, never shown to the user.
 */
function sendApiError(res: Response, err: any, fallbackMessage: string) {
  const raw = String(err?.message || '');
  // @google/genai keeps the real reason (e.g. "API key not valid") in `body`, not `message`
  const low = `${raw} ${typeof err?.body === 'string' ? err.body : ''}`.toLowerCase();
  const st = Number(err?.status) || 0;
  const ai = err?.provider || 'The AI';
  let status = 500;
  let code = 'UNKNOWN';
  let title = 'Something went wrong';
  let error = fallbackMessage;

  if (err?.friendly) {
    ({ status, code, title } = err.friendly);
    error = raw || fallbackMessage;
  } else if (st === 429 || st === 413 || /quota|rate.?limit|resource_exhausted|too many requests|tokens per minute/.test(low)) {
    [status, code, title] = [429, 'AI_QUOTA', `${ai} limit reached`];
    error = `The ${ai} quota or rate limit was hit on every model tried. Wait 1-2 minutes and try again, or pick another model / provider in AI settings (account menu, top right) (free Groq allows only ~8,000 tokens per minute, which big circulars can exceed).`;
  } else if (st === 403 || /permission|api key not valid|api_key_invalid|invalid api key|billing|unauthenticated/.test(low) || (st === 401 && /key|credential/.test(low))) {
    [status, code, title] = [403, 'AI_KEY', `${ai} API key problem`];
    error = `${ai} rejected the API key (invalid, expired, restricted, or billing is disabled). Update it in AI settings (account menu, top right).`;
  } else if (st === 503 || /overloaded|unavailable|high demand/.test(low)) {
    [status, code, title] = [503, 'AI_BUSY', `${ai} is busy`];
    error = `${ai} is overloaded right now. Please try again in a minute.`;
  } else if (st === 500 || st === 502 || st === 504 || /internal error|internal server error|\binternal\b/.test(low)) {
    [status, code, title] = [502, 'AI_SERVER', `${ai} server error`];
    error = `${ai} returned a temporary server error while reading this circular. Please retry in a moment, or switch to another model in AI settings (account menu, top right).`;
  } else if (st === 404 || /model.*not found|not found.*model|does not exist|decommissioned|(image|vision).*not supported|not support.*image/.test(low)) {
    [status, code, title] = [502, 'AI_MODEL', `${ai} model unavailable`];
    error = `The selected ${ai} model is unavailable or cannot read this kind of input. Pick another model in AI settings (account menu, top right) (for PDFs and images on Groq, use a vision model such as qwen/qwen3.8-27b).`;
  } else if (/safety|blocked|prohibited|recitation/.test(low)) {
    [status, code, title] = [422, 'AI_BLOCKED', 'Document was blocked'];
    error = `${ai} refused to read this document. Try a clearer copy or paste the circular text instead.`;
  } else if (st === 400 || /invalid argument|unsupported|too many pages|exceeds|payload|request entity/.test(low)) {
    [status, code, title] = [422, 'AI_BAD_FILE', 'File could not be processed'];
    error = `${ai} could not process this file (it may be corrupted, password-protected, or too large). Try another copy, or paste the text.`;
  } else if (/pdfjs|@napi-rs\/canvas|canvasfactory|dommatrix|err_module_not_found|cannot find (module|package)/.test(low)) {
    [status, code, title] = [501, 'PDF_RENDER', 'PDF rendering unavailable'];
    error = 'This server cannot convert PDF pages into images for Groq. Switch to Google Gemini in AI settings (account menu, top right), upload a screenshot/image, or paste the circular text.';
  } else if (/timeout|timed out|etimedout|deadline|aborted|econnreset|fetch failed|enotfound|econnrefused/.test(low)) {
    [status, code, title] = [504, 'TIMEOUT', 'Request timed out'];
    error = 'The connection timed out before the task finished. Check your internet and try again.';
  } else if (raw || typeof err?.body === 'string') {
    let bodyMsg = '';
    if (typeof err?.body === 'string') {
      try {
        const parsed = JSON.parse(err.body);
        const item = Array.isArray(parsed) ? parsed[0] : parsed;
        bodyMsg = String(item?.error?.message || item?.message || '');
      } catch {
        bodyMsg = err.body;
      }
    }
    const safeDetail = (bodyMsg || raw)
      .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted]')
      .replace(/gsk_[0-9A-Za-z_-]{10,}/g, '[redacted]')
      .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180);
    if (safeDetail) {
      error = `${fallbackMessage} (${safeDetail})`;
    }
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
      if (infoRes.status === 400 || infoRes.status === 401) {
        verifiedTokens.delete(token);
        res.status(401).json({ error: 'Your Google session expired. Please sign in again.' });
        return;
      }
      res.status(503).json({ error: 'Could not verify your Google session right now. Please try again in a moment.' });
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

/**
 * Runs one structured extraction with the user's own AI settings
 * (`settings` = { provider: 'gemini' | 'groq', model, apiKey }; the key is required, a blank model uses the default)
 * and returns the parsed JSON object. Thrown errors carry `provider` for sendApiError.
 */
async function runAi(
  settings: any,
  task: {
    system: string;
    prompt: string;
    schema: object;
    file?: { mimeType: string; base64: string };
    rawText?: string;
    deepThinking?: boolean;
  }
): Promise<any> {
  const provider: 'gemini' | 'groq' = settings?.provider === 'groq' ? 'groq' : 'gemini';
  const label = provider === 'groq' ? 'Groq' : 'Gemini';
  try {
    const apiKey = String(settings?.apiKey || '').trim();
    if (!apiKey) {
      throw Object.assign(
        new Error(`AI is not set up yet. Open AI settings (account menu), choose a provider and add your ${label} API key.`),
        { friendly: { status: 400, code: 'AI_SETUP', title: 'Set up AI first' } }
      );
    }
    const models = Array.from(
      new Set([String(settings?.model || '').trim() || DEFAULT_AI_MODELS[provider][0], ...DEFAULT_AI_MODELS[provider]])
    );
    const promptText = task.rawText ? `${task.prompt}\n\nCircular text:\n${task.rawText}` : task.prompt;

    // Groq cannot read PDFs, so PDF pages are rendered to JPEG for its vision model
    let groqImages: Array<{ mimeType: string; base64: string }> = [];
    if (provider === 'groq' && task.file) {
      groqImages = [task.file];
      if (task.file.mimeType === 'application/pdf') {
        try {
          const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
          // pdfjs requires forward slashes with a trailing "/", even on Windows
          const pdfjsDir = path.resolve(__dirname, 'node_modules', 'pdfjs-dist').replace(/\\/g, '/');
          const doc = await pdfjs.getDocument({
            data: new Uint8Array(Buffer.from(task.file.base64, 'base64')),
            cMapUrl: `${pdfjsDir}/cmaps/`,
            cMapPacked: true,
            standardFontDataUrl: `${pdfjsDir}/standard_fonts/`,
          }).promise;
          try {
            groqImages = [];
            for (let n = 1; n <= Math.min(doc.numPages, GROQ_MAX_PAGES); n++) {
              const page = await doc.getPage(n);
              const unit = page.getViewport({ scale: 1 });
              const viewport = page.getViewport({ scale: GROQ_PAGE_LONG_SIDE_PX / Math.max(unit.width, unit.height) });
              const { canvas, context } = (doc as any).canvasFactory.create(viewport.width, viewport.height);
              await page.render({ canvasContext: context, viewport, canvas } as any).promise;
              groqImages.push({ mimeType: 'image/jpeg', base64: canvas.toBuffer('image/jpeg', 80).toString('base64') });
            }
            if (doc.numPages > GROQ_MAX_PAGES) {
              console.warn(`[ai] Groq reads only the first ${GROQ_MAX_PAGES} of ${doc.numPages} pages`);
            }
          } finally {
            await doc.destroy().catch(() => {});
          }
        } catch (renderErr: any) {
          console.error('[ai] Groq PDF-to-image render failed:', renderErr?.message || renderErr);
          throw Object.assign(
            new Error('This server cannot convert PDF pages into images for Groq. Switch to Google Gemini in AI settings (account menu, top right), upload a screenshot/image, or paste the circular text.'),
            { friendly: { status: 501, code: 'PDF_RENDER', title: 'PDF rendering unavailable' } }
          );
        }
      }
      if (groqImages.reduce((sum, img) => sum + img.base64.length, 0) > GROQ_MAX_IMAGE_BASE64) {
        throw Object.assign(
          new Error('Groq accepts at most about 3 MB of images per request. Upload a smaller image, paste the circular text, or switch to Gemini in AI settings (account menu, top right).'),
          { friendly: { status: 413, code: 'AI_BAD_FILE', title: 'File too large for Groq' } }
        );
      }
    }

    let outputText = '';
    for (const model of models) {
      const startedAt = Date.now();
      try {
        console.log(`[ai] trying ${label} ${model}...`);
        if (provider === 'gemini') {
          const input: any[] = task.file
            ? [{ type: task.file.mimeType === 'application/pdf' ? 'document' : 'image', mime_type: task.file.mimeType, data: task.file.base64 }]
            : [];
          input.push({ type: 'text', text: promptText });
          const interaction: any = await new GoogleGenAI({
            apiKey,
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
          }).interactions.create({
            model,
            input,
            system_instruction: task.system,
            response_format: { type: 'text', mime_type: 'application/json', schema: task.schema },
            generation_config: {
              thinking_level: task.deepThinking && /helium|hydrogen/.test(model) ? 'high' : 'medium',
            },
            store: false,
          });
          outputText = interaction?.output_text || '';
        } else {
          const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(180_000),
            body: JSON.stringify({
              model,
              temperature: 0.1,
              response_format: { type: 'json_object' },
              messages: [
                {
                  role: 'system',
                  content: `${task.system}\n\nReply with ONE JSON object only, matching this JSON Schema:\n${JSON.stringify(task.schema)}`,
                },
                {
                  role: 'user',
                  content: groqImages.length
                    ? [
                        ...groqImages.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.base64}` } })),
                        { type: 'text', text: promptText },
                      ]
                    : promptText,
                },
              ],
            }),
          });
          const groqJson: any = await groqRes.json().catch(() => ({}));
          if (!groqRes.ok) {
            throw Object.assign(new Error(groqJson?.error?.message || `Groq returned status ${groqRes.status}`), { status: groqRes.status });
          }
          outputText = groqJson?.choices?.[0]?.message?.content || '';
        }
        console.log(`[ai] ${label} ${model} done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
        break;
      } catch (modelErr: any) {
        const errDetail = `${String(modelErr?.message || '')} ${typeof modelErr?.body === 'string' ? modelErr.body : ''}`;
        console.warn(`[ai] ${label} ${model} failed after ${((Date.now() - startedAt) / 1000).toFixed(1)}s: ${modelErr?.status || ''} ${errDetail.replace(/\s+/g, ' ').slice(0, 220)}`);
        const status = Number(modelErr?.status) || 0;
        const retryable =
          [429, 500, 502, 503, 404].includes(status) ||
          /quota|rate.?limit|resource_exhausted|overloaded|not found|does not exist|internal/.test(errDetail.toLowerCase());
        if (!retryable || model === models[models.length - 1]) throw modelErr;
      }
    }

    const unfenced = outputText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    for (const candidate of [unfenced, unfenced.match(/\{[\s\S]*\}/)?.[0]]) {
      try {
        if (candidate) return JSON.parse(candidate);
      } catch {}
    }
    throw Object.assign(
      new Error(`${label} returned an empty or unreadable answer. Retry, try a clearer copy, or pick another model in AI settings (account menu, top right).`),
      { friendly: { status: 502, code: 'AI_EMPTY', title: 'Nothing could be read' } }
    );
  } catch (err: any) {
    if (err && typeof err === 'object' && !err.friendly) err.provider = label;
    throw err;
  }
}

const TELETALK_ORIGIN = 'https://alljobs.teletalk.com.bd';
const TELETALK_MEDIA = `${TELETALK_ORIGIN}/media`;
const GOV_JOBS_CACHE_TTL_MS = 12 * 60 * 60_000;
const govJobsCache = new Map<string, { value: unknown; expiresAt: number }>();

function teletalkMediaUrl(relPath: unknown): string {
  const cleaned = String(relPath || '').trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || !/^[A-Za-z0-9_./-]+$/.test(cleaned)) return '';
  return `${TELETALK_MEDIA}/${cleaned}`;
}

function teletalkIsoToBst(iso: unknown): string {
  const ms = Date.parse(String(iso || ''));
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + 6 * 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ');
}

function safeHttpUrl(raw: unknown): string {
  try {
    const parsed = new URL(String(raw || '').trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

async function fetchTeletalkJson(apiPath: string, bypassCache = false): Promise<any> {
  if (!apiPath.startsWith('/api/v1/')) {
    throw new Error('Unsupported Teletalk path.');
  }
  const url = `${TELETALK_ORIGIN}${apiPath}`;
  if (!bypassCache) {
    const cached = govJobsCache.get(url);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: `${TELETALK_ORIGIN}/jobs/government`,
      },
    });
    if (!response.ok) {
      throw new Error(`Teletalk returned status ${response.status} while loading government jobs.`);
    }
    const json = await response.json();
    if (govJobsCache.size > 40) {
      const oldest = govJobsCache.keys().next().value;
      if (oldest) govJobsCache.delete(oldest);
    }
    govJobsCache.set(url, { value: json, expiresAt: Date.now() + GOV_JOBS_CACHE_TTL_MS });
    return json;
  } catch (err: any) {
    if (isAbortError(err)) {
      throw new Error('Teletalk took too long to load government jobs. Please try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function mapGovOrg(raw: any) {
  const posts = Array.isArray(raw?.govt_jobs) ? raw.govt_jobs : [];
  return {
    id: Number(raw?.id) || 0,
    name: String(raw?.name || '').trim(),
    nameBn: String(raw?.name_bn || '').trim(),
    shortName: String(raw?.short_name || '').trim(),
    logoUrl: teletalkMediaUrl(raw?.logo),
    website: safeHttpUrl(raw?.website),
    openings: posts.length,
    posts: posts.map((job: any) => ({
      id: Number(job?.id) || 0,
      postName: String(job?.job_title || '').trim(),
      postNameBn: String(job?.job_title_bn || '').trim(),
    })),
  };
}

function mapGovPost(raw: any) {
  const org = raw?.job_utilities_govtorganization || {};
  return {
    id: Number(raw?.id || raw?.job_primary_id) || 0,
    jobCode: String(raw?.job_id || '').trim(),
    postName: String(raw?.job_title || '').trim(),
    postNameBn: String(raw?.job_title_bn || '').trim(),
    vacancies: raw?.vacancy_not_specific ? 'Not specified' : String(raw?.vacancy || '').trim(),
    startDate: teletalkIsoToBst(raw?.published_date),
    endDate: teletalkIsoToBst(raw?.deadline_date),
    applyUrl: safeHttpUrl(raw?.application_site || raw?.application_site_url),
    orgId: Number(raw?.organization_id || org?.id) || 0,
    orgName: String(org?.name || raw?.org_name || '').trim(),
    orgNameBn: String(org?.name_bn || raw?.org_name_bn || '').trim(),
    shortName: String(org?.short_name || raw?.short_name || '').trim(),
    logoUrl: teletalkMediaUrl(org?.logo || raw?.logo),
    website: safeHttpUrl(org?.website || raw?.website),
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

  app.get('/api/gov-circulars', verifyBearerToken, async (req: Request, res: Response) => {
    try {
      const search = String(req.query.search || '').trim().slice(0, 80);
      const orgId = Number(req.query.orgId) || 0;
      const bypassCache = req.query.refresh === '1';
      if (orgId > 0) {
        const json = await fetchTeletalkJson(
          `/api/v1/govt-jobs/list?orgId=${orgId}&skipLimit=YES`,
          bypassCache
        );
        const posts = (Array.isArray(json?.govtJobs) ? json.govtJobs : [])
          .map(mapGovPost)
          .filter((job: { id: number }) => job.id > 0);
        res.json({ posts, source: `${TELETALK_ORIGIN}/jobs/government/${orgId}` });
        return;
      }

      if (search) {
        const posts: ReturnType<typeof mapGovPost>[] = [];
        let page = 1;
        let total = Infinity;
        while (posts.length < total && page <= 8) {
          const qs = new URLSearchParams({
            searchKeyword: search,
            page: String(page),
            limit: '20',
          });
          const json = await fetchTeletalkJson(`/api/v1/published-jobs/search?${qs}`, bypassCache);
          const batch = Array.isArray(json?.govtJobs) ? json.govtJobs : [];
          total = Number(json?.count) || batch.length;
          posts.push(...batch.map(mapGovPost).filter((job: { id: number }) => job.id > 0));
          if (!batch.length) break;
          page += 1;
        }
        res.json({ posts, source: `${TELETALK_ORIGIN}/jobs/government` });
        return;
      }

      const orgs: ReturnType<typeof mapGovOrg>[] = [];
      let page = 1;
      let total = Infinity;
      while (orgs.length < total && page <= 12) {
        const json = await fetchTeletalkJson(`/api/v1/govt-jobs/org-list?page=${page}&limit=20`, bypassCache);
        const batch = Array.isArray(json?.govtOrgJobs) ? json.govtOrgJobs : [];
        total = Number(json?.count) || batch.length;
        orgs.push(...batch.map(mapGovOrg).filter((org: { id: number }) => org.id > 0));
        if (!batch.length) break;
        page += 1;
      }

      const published: ReturnType<typeof mapGovPost>[] = [];
      const firstJobs = await fetchTeletalkJson(
        '/api/v1/published-jobs/search?searchKeyword=&page=1&limit=20',
        bypassCache
      );
      const firstBatch = Array.isArray(firstJobs?.govtJobs) ? firstJobs.govtJobs : [];
      published.push(...firstBatch.map(mapGovPost).filter((job: { id: number }) => job.id > 0));
      const jobTotal = Number(firstJobs?.count) || published.length;
      const pageSize = firstBatch.length || 20;
      const lastPage = Math.min(20, Math.max(1, Math.ceil(jobTotal / pageSize)));
      for (let start = 2; start <= lastPage; start += 4) {
        const pageNos = [];
        for (let p = start; p < start + 4 && p <= lastPage; p++) pageNos.push(p);
        const pages = await Promise.all(
          pageNos.map((p) =>
            fetchTeletalkJson(`/api/v1/published-jobs/search?searchKeyword=&page=${p}&limit=20`, bypassCache)
          )
        );
        for (const json of pages) {
          const batch = Array.isArray(json?.govtJobs) ? json.govtJobs : [];
          published.push(...batch.map(mapGovPost).filter((job: { id: number }) => job.id > 0));
        }
      }

      res.json({
        orgs,
        posts: published,
        orgCount: orgs.length,
        openingCount: orgs.reduce((sum, org) => sum + org.openings, 0),
        source: `${TELETALK_ORIGIN}/jobs/government`,
      });
    } catch (err: any) {
      sendApiError(res, err, 'Could not load running government job circulars.');
    }
  });

  app.get('/api/gov-circulars/:jobId', verifyBearerToken, async (req: Request, res: Response) => {
    const jobId = Number(req.params.jobId) || 0;
    if (jobId <= 0) {
      res.status(400).json({ error: 'Please choose a valid government job post.' });
      return;
    }
    try {
      const json = await fetchTeletalkJson(`/api/v1/govt-jobs/public-details?id=${jobId}`);
      const details = json?.details;
      if (!details) {
        res.status(404).json({ error: 'That government job post is no longer available.' });
        return;
      }
      const mapped = mapGovPost(details);
      const minAge = Number(details?.min_age);
      const maxAge = Number(details?.max_age);
      res.json({
        job: {
          ...mapped,
          circularRef: String(details?.advertisement_no || mapped.jobCode || '').trim(),
          ageLimit:
            Number.isFinite(minAge) && Number.isFinite(maxAge) && (minAge > 0 || maxAge > 0)
              ? `${minAge || ''}${minAge && maxAge ? '–' : ''}${maxAge || ''}`.trim()
              : '',
          circularPdfUrl: teletalkMediaUrl(details?.advertisement_file),
          teletalkUrl: `${TELETALK_ORIGIN}/jobs/government/${mapped.orgId}?jobId=${mapped.id}`,
        },
      });
    } catch (err: any) {
      sendApiError(res, err, 'Could not load that government job circular.');
    }
  });

  // SSRF-safe authenticated proxy so external PDF URLs can be previewed inline without X-Frame-Options issues
  app.post('/api/preview-circular', verifyBearerToken, async (req: Request, res: Response) => {
    const pdfUrl = typeof req.body?.pdfUrl === 'string' ? req.body.pdfUrl.trim() : '';
    if (!pdfUrl) {
      res.status(400).json({ error: 'Please enter a PDF or image URL to preview.' });
      return;
    }

    const rawStart = req.body?.start;
    const rawEnd = req.body?.end;
    const isChunkReq =
      typeof rawStart === 'number' &&
      typeof rawEnd === 'number' &&
      Number.isInteger(rawStart) &&
      Number.isInteger(rawEnd) &&
      rawStart >= 0 &&
      rawEnd >= rawStart &&
      rawEnd - rawStart < PREVIEW_SINGLE_RESPONSE_LIMIT;

    try {
      if (isChunkReq) {
        const cached = recentPdfCache.get(pdfUrl);
        if (cached && cached.expiresAt > Date.now()) {
          const fullBuf = Buffer.from(cached.value.base64, 'base64');
          if (rawStart >= fullBuf.length) {
            res.status(416).json({ error: 'Requested PDF chunk is out of range.' });
            return;
          }
          const safeEnd = Math.min(fullBuf.length - 1, rawEnd);
          const slice = fullBuf.subarray(rawStart, safeEnd + 1);
          res.status(206);
          res.setHeader('Content-Type', cached.value.mimeType);
          res.setHeader('X-Mime-Type', cached.value.mimeType);
          res.setHeader('X-Total-Bytes', String(fullBuf.length));
          res.setHeader('X-Chunk-Start', String(rawStart));
          res.setHeader('X-Chunk-End', String(safeEnd));
          res.setHeader('X-Chunk-Size', String(PREVIEW_CHUNK_SIZE));
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Cache-Control', 'private, max-age=300');
          res.send(slice);
          return;
        }
        const chunk = await fetchRemoteChunk(pdfUrl, rawStart, rawEnd);
        const safeEnd = rawStart + chunk.buffer.length - 1;
        res.status(206);
        res.setHeader('Content-Type', chunk.mimeType);
        res.setHeader('X-Mime-Type', chunk.mimeType);
        res.setHeader('X-Total-Bytes', String(chunk.totalBytes));
        res.setHeader('X-Chunk-Start', String(rawStart));
        res.setHeader('X-Chunk-End', String(safeEnd));
        res.setHeader('X-Chunk-Size', String(PREVIEW_CHUNK_SIZE));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.send(chunk.buffer);
        return;
      }

      const fetched = await fetchCircularFileFromUrl(pdfUrl);
      const buffer = Buffer.from(fetched.base64, 'base64');
      res.setHeader('Content-Type', fetched.mimeType);
      res.setHeader('X-Mime-Type', fetched.mimeType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=300');

      // Vercel serverless responses cap at 4.5 MB — return the first 2.5 MB chunk with 206 so
      // the frontend stitches larger PDFs seamlessly without hitting FUNCTION_PAYLOAD_TOO_LARGE.
      if (buffer.length > PREVIEW_SINGLE_RESPONSE_LIMIT) {
        const end = Math.min(buffer.length - 1, PREVIEW_CHUNK_SIZE - 1);
        res.status(206);
        res.setHeader('X-Total-Bytes', String(buffer.length));
        res.setHeader('X-Chunk-Start', '0');
        res.setHeader('X-Chunk-End', String(end));
        res.setHeader('X-Chunk-Size', String(PREVIEW_CHUNK_SIZE));
        res.send(buffer.subarray(0, end + 1));
        return;
      }

      res.send(buffer);
    } catch (err: any) {
      sendApiError(res, err, 'Could not load PDF preview.');
    }
  });

  app.post('/api/extract-circular', verifyBearerToken, async (req: Request, res: Response) => {
    try {
      const { pdfBase64, mimeType, pdfUrl, rawText, sourceUrl, ai } = req.body ?? {};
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

      let file: { mimeType: string; base64: string } | undefined;
      let circularText = '';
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

        file = { mimeType: effectiveMime, base64: strippedBase64 };
      } else if (typeof pdfUrl === 'string' && pdfUrl.trim().length > 0) {
        const fetched = await fetchCircularFileFromUrl(pdfUrl.trim());
        fallbackUrl = cleanedSourceUrl || fetched.finalUrl;
        file = { mimeType: fetched.mimeType, base64: fetched.base64 };
      } else if (typeof rawText === 'string' && rawText.trim().length >= 20) {
        circularText = rawText.trim().slice(0, 60000);
      } else {
        res.status(400).json({
          error: 'Upload a circular PDF/image, paste a PDF URL, or paste circular text (at least 20 characters).',
        });
        return;
      }

      const parsed = await runAi(ai, {
        system: systemInstruction,
        prompt: instructionPrompt,
        schema: CIRCULAR_SCHEMA,
        file,
        rawText: circularText,
        deepThinking: true,
      });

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
        description:
          'FULL verbatim payment method & step-by-step instructions printed on the unpaid document (keep each line separated by \\n). Include the "Your User ID: ... pay the application fee within <time>..." line, 1st - SMS Format + [Example : ...] + 1st-SMS Reply, 2nd - SMS Format + [Example : ...] + 2nd-SMS Reply, shortcode (e.g. 16222), or full bKash/Nagad/bank payment steps if non-Teletalk. Empty string if absent.',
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
        'any explicitly printed application submission time as appliedAt (leave empty otherwise), and the COMPLETE verbatim payment method / SMS payment instructions section (including the User ID & deadline line, 1st SMS format, Example, 1st-SMS Reply, 2nd SMS format, Example, 2nd-SMS Reply, and shortcode, keeping separate lines). Convert Bangla digits (০-৯) to ASCII (0-9). Leave absent fields empty.';

      const parsed = await runAi(req.body?.ai, {
        system: systemInstruction,
        prompt: 'Read this Applicant Copy or Admit Card carefully and extract documentType, organization, postName, postNameEnglish, postNameBangla, circularRef, userId, paymentStatus, appliedAt, feeDeadline, paymentInstruction (full verbatim payment steps from the bottom of the unpaid copy, preserving line breaks), examDateHint, and applicantName.',
        schema: APPLICANT_COPY_SCHEMA,
        file: { mimeType: effectiveMime, base64: strippedBase64 },
      });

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
          paymentInstruction: toAsciiDigits(sanitizeString(parsed?.paymentInstruction))
            .split(/\r?\n/)
            .map((line) => line.replace(/\s+/g, ' ').trim())
            .filter(Boolean)
            .join('\n'),
          examDateHint: toAsciiDigits(sanitizeString(parsed?.examDateHint)),
          applicantName: sanitizeString(parsed?.applicantName),
        },
      });
    } catch (err: any) {
      sendApiError(res, err, 'Failed to read Applicant Copy.');
    }
  });

  // Vercel serves the Vite build and /pdfjs from the CDN. Local/Render still
  // need Express to host those files and to listen on a port.
  if (!process.env.VERCEL) {
    // Serve PDF.js CMap & standard font tables locally (zero external CDN needed for Bangla/CID PDFs)
    const pdfjsDir = path.resolve(__dirname, 'node_modules', 'pdfjs-dist');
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

  return app;
}

const app = await startServer().catch((err) => {
  console.error('Failed to start server:', err);
  if (!process.env.VERCEL) {
    process.exit(1);
  }
  throw err;
});

export default app;
