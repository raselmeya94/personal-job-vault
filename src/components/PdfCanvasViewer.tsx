import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ExternalLink } from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfCanvasViewerProps {
  url: string;
  zoom: number;
  externalUrl?: string | null;
  onPageCount?: (count: number) => void;
}

/**
 * Renders PDF pages directly onto HTML5 canvases via PDF.js so previews never
 * trigger Chrome's "This page has been blocked by Chrome" iframe PDF error.
 */
export function PdfCanvasViewer({
  url,
  zoom,
  externalUrl,
  onPageCount,
}: PdfCanvasViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  // Measure container width so pages auto-fit nicely on any screen size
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

  // Load PDF document from blob:/data:/same-origin URL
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
        const res = await fetch(url);
        if (!res.ok) {
          throw new Error('Could not read the PDF bytes for preview.');
        }
        const data = await res.arrayBuffer();
        if (cancelled) return;

        loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(data),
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
        setError(
          err?.message ||
            'Could not render this PDF inline. Try downloading or opening it in a new tab.'
        );
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (loadingTask) {
        loadingTask.destroy().catch(() => {});
      }
    };
  }, [url]);

  if (loading) {
    return (
      <div
        ref={containerRef}
        className="flex h-full min-h-[320px] flex-col items-center justify-center gap-2 p-6 text-center text-xs text-slate-500"
      >
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-teal-700" />
        <span>Rendering circular pages...</span>
      </div>
    );
  }

  if (error || !pdfDoc) {
    return (
      <div
        ref={containerRef}
        className="flex h-full min-h-[320px] flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <AlertCircle className="h-6 w-6 text-amber-600" />
        <p className="max-w-sm text-xs leading-relaxed text-slate-600">
          {error || 'Could not render this PDF inline.'}
        </p>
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
    );
  }

  const targetWidth = Math.max(260, (containerWidth || 560) - 24) * zoom;
  const pageNumbers = Array.from({ length: pageCount }, (_, i) => i + 1);

  return (
    <div ref={containerRef} className="min-h-full space-y-3 p-3">
      {pageNumbers.map((pageNum) => (
        <PdfPageCanvas
          key={`${url}-p${pageNum}`}
          pdfDoc={pdfDoc}
          pageNumber={pageNum}
          totalPages={pageCount}
          targetWidth={targetWidth}
        />
      ))}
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

  useEffect(() => {
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    setRendering(true);

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const cssScale = Math.max(0.4, Math.min(3.5, targetWidth / baseViewport.width));
        const outputScale = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: cssScale });

        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(outputScale, 0, 0, outputScale, 0, 0);

        renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
        });
        await renderTask.promise;
        if (!cancelled) setRendering(false);
      } catch (err: any) {
        if (err?.name === 'RenderingCancelledException') return;
        if (!cancelled) setRendering(false);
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
        {rendering && (
          <div className="absolute inset-0 flex items-center justify-center rounded bg-white/70">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-teal-700" />
          </div>
        )}
      </div>
    </div>
  );
}
