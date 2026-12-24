import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ExternalLink, RotateCcw } from 'lucide-react';
// Legacy build polyfills newer JS APIs (Promise.try, Map.getOrInsertComputed, etc.)
// so previews also work in browsers that are not on the very latest version.
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { notify } from '../lib/notify';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfCanvasViewerProps {
  data?: Uint8Array | null;
  url?: string | null;
  zoom: number;
  externalUrl?: string | null;
  onPageCount?: (count: number) => void;
  onRetry?: () => void;
  onSwitchToNative?: () => void;
}

/**
 * Renders PDF pages directly onto HTML5 canvases via PDF.js so previews work
 * reliably across nested iframes, URL proxies, desktop Chrome, and mobile
 * without triggering "This page has been blocked by Chrome".
 */
export function PdfCanvasViewer({
  data,
  url,
  zoom,
  externalUrl,
  onPageCount,
  onRetry,
  onSwitchToNative,
}: PdfCanvasViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  // Always keep containerRef mounted on the outer div so ResizeObserver never detaches
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) setContainerWidth(w);
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      const obs = new ResizeObserver(measure);
      obs.observe(el);
      return () => obs.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  // Load PDF document using a cloned byte buffer so worker transfer never detaches state
  useEffect(() => {
    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    setLoading(true);
    setError(null);
    setPdfDoc(null);
    setPageCount(0);
    onPageCount?.(0);

    (async () => {
      try {
        let bytes: Uint8Array;
        if (data && data.byteLength > 0) {
          // Copy buffer so PDF.js transferring it to the Web Worker does not detach caller's copy
          bytes = data.slice();
        } else if (url) {
          const res = await fetch(url);
          if (!res.ok) {
            throw new Error('Could not read the PDF bytes for preview.');
          }
          bytes = new Uint8Array(await res.arrayBuffer());
        } else {
          throw new Error('No PDF data available to preview.');
        }

        if (bytes.byteLength < 5) {
          throw new Error('The downloaded PDF file appears empty or incomplete.');
        }

        if (cancelled) return;

        loadingTask = pdfjsLib.getDocument({
          data: bytes,
          cMapUrl: '/pdfjs/cmaps/',
          cMapPacked: true,
          standardFontDataUrl: '/pdfjs/standard_fonts/',
          wasmUrl: '/pdfjs/wasm/',
          iccUrl: '/pdfjs/iccs/',
          useSystemFonts: true,
        });

        const doc = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy().catch(() => {});
          return;
        }
        setPdfDoc(doc);
        setPageCount(doc.numPages);
        onPageCount?.(doc.numPages);
        setLoading(false);
      } catch (err: any) {
        if (cancelled) return;
        const msg =
          err?.name === 'PasswordException'
            ? 'This PDF is password-protected, so it cannot be previewed.'
            : err?.name === 'InvalidPDFException'
              ? 'This file is not a valid PDF (it may be corrupted or incomplete).'
              : err?.message ||
                'Could not render this PDF inline. Try downloading or opening it in a new tab.';
        setError(msg);
        notify('warning', 'PDF preview failed', msg);
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (loadingTask) {
        loadingTask.destroy().catch(() => {});
      }
    };
  }, [data, url]);

  const effectiveWidth = containerWidth > 0 ? containerWidth : 560;
  const targetWidth = Math.max(260, effectiveWidth - 24) * zoom;
  const pageNumbers = Array.from({ length: pageCount }, (_, i) => i + 1);

  return (
    <div ref={containerRef} className="min-h-full w-full">
      {loading ? (
        <div className="flex h-full min-h-[360px] flex-col items-center justify-center gap-2 p-6 text-center text-xs text-slate-500">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-teal-700" />
          <span>Rendering circular pages...</span>
        </div>
      ) : error || !pdfDoc ? (
        <div className="flex h-full min-h-[360px] flex-col items-center justify-center gap-3 p-6 text-center">
          <AlertCircle className="h-6 w-6 text-amber-600" />
          <p className="max-w-sm text-xs leading-relaxed text-slate-600">
            {error || 'Could not render this PDF inline.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {onSwitchToNative && (
              <button
                type="button"
                onClick={onSwitchToNative}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Try Browser Viewer
              </button>
            )}
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retry preview
              </button>
            )}
            {externalUrl && (
              <a
                href={externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800"
              >
                Open original PDF in new tab
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>
      ) : (
        <div className="w-fit min-w-full space-y-3 p-3 mx-auto">
          {pageNumbers.map((pageNum) => (
            <PdfPageCanvas
              key={`${pageCount}-${url || 'bytes'}-p${pageNum}`}
              pdfDoc={pdfDoc}
              pageNumber={pageNum}
              totalPages={pageCount}
              targetWidth={targetWidth}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface PdfPageCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  totalPages: number;
  targetWidth: number;
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  totalPages,
  targetWidth,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendering, setRendering] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    setRendering(true);
    setPageError(null);

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const cssScale = Math.max(0.35, Math.min(4, targetWidth / baseViewport.width));
        const outputScale = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: cssScale });

        canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
        canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Canvas 2D context is unavailable.');
        }

        // In pdfjs-dist v5/v6, pass HiDPI scaling via transform (not ctx.setTransform)
        const transform =
          outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;

        renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
          transform,
        });
        await renderTask.promise;
        if (!cancelled) setRendering(false);
      } catch (err: any) {
        if (err?.name === 'RenderingCancelledException') return;
        if (!cancelled) {
          setPageError(err?.message || `Could not draw page ${pageNumber}.`);
          setRendering(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [pdfDoc, pageNumber, targetWidth]);

  return (
    <div className="flex flex-col items-center">
      {totalPages > 1 && (
        <span className="mb-1 text-[11px] font-medium text-slate-500">
          Page {pageNumber} of {totalPages}
        </span>
      )}
      <div className="relative rounded border border-slate-200 bg-white shadow-xs">
        <canvas ref={canvasRef} className="block rounded" />
        {rendering && !pageError && (
          <div className="absolute inset-0 flex min-h-[120px] items-center justify-center rounded bg-white/75">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-teal-700" />
          </div>
        )}
        {pageError && (
          <div className="flex min-h-[120px] min-w-[260px] flex-col items-center justify-center gap-1.5 p-4 text-center text-xs text-amber-800">
            <AlertCircle className="h-4 w-4" />
            <span>{pageError}</span>
          </div>
        )}
      </div>
    </div>
  );
}
