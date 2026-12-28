export interface ProxiedPdfResult {
  bytes: Uint8Array<ArrayBuffer>;
  mimeType: string;
}

export class PdfProxyError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'PdfProxyError';
    this.status = status;
  }
}

/**
 * Fetches a PDF/image through /api/preview-circular and transparently stitches
 * Vercel-safe HTTP 206 byte chunks when the file exceeds 3.5 MB.
 */
export async function fetchPdfBytesViaProxy(
  pdfUrl: string,
  token: string,
  signal?: AbortSignal
): Promise<ProxiedPdfResult> {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  const firstRes = await fetch('/api/preview-circular', {
    method: 'POST',
    headers,
    body: JSON.stringify({ pdfUrl }),
    signal,
  });

  if (firstRes.status === 401) {
    throw new PdfProxyError('Your Google session expired.', 401);
  }
  if (!firstRes.ok) {
    const errJson = await firstRes.json().catch(() => ({}));
    throw new PdfProxyError(
      errJson?.error || 'Could not load inline preview for this link.',
      firstRes.status
    );
  }

  const headerType = (
    firstRes.headers.get('x-mime-type') ||
    firstRes.headers.get('content-type') ||
    'application/pdf'
  )
    .split(';')[0]
    .trim()
    .toLowerCase();

  const firstChunk = new Uint8Array(await firstRes.arrayBuffer());

  if (firstRes.status !== 206) {
    return { bytes: firstChunk, mimeType: headerType };
  }

  const totalBytes = Number(firstRes.headers.get('x-total-bytes')) || 0;
  const chunkSize = Number(firstRes.headers.get('x-chunk-size')) || 2_500_000;
  const firstEnd = Number(firstRes.headers.get('x-chunk-end'));
  if (!totalBytes || totalBytes <= firstChunk.byteLength || Number.isNaN(firstEnd)) {
    return { bytes: firstChunk, mimeType: headerType };
  }

  const remainingRanges: Array<[number, number]> = [];
  for (let start = firstEnd + 1; start < totalBytes; start += chunkSize) {
    remainingRanges.push([start, Math.min(totalBytes - 1, start + chunkSize - 1)]);
  }

  const remainingChunks = await Promise.all(
    remainingRanges.map(async ([start, end]) => {
      const res = await fetch('/api/preview-circular', {
        method: 'POST',
        headers,
        body: JSON.stringify({ pdfUrl, start, end }),
        signal,
      });
      if (res.status === 401) {
        throw new PdfProxyError('Your Google session expired.', 401);
      }
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new PdfProxyError(
          errJson?.error || 'Could not finish downloading the PDF preview.',
          res.status
        );
      }
      return new Uint8Array(await res.arrayBuffer());
    })
  );

  const totalReceived =
    firstChunk.byteLength + remainingChunks.reduce((sum, c) => sum + c.byteLength, 0);
  const combined = new Uint8Array(totalReceived);
  combined.set(firstChunk, 0);
  let offset = firstChunk.byteLength;
  for (const chunk of remainingChunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { bytes: combined, mimeType: headerType };
}
