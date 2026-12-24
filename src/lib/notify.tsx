import { useSyncExternalStore } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export type NoticeTone = 'success' | 'error' | 'warning' | 'info';

interface Notice {
  id: number;
  tone: NoticeTone;
  title: string;
  message: string;
}

let notices: Notice[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

const publish = (next: Notice[]) => {
  notices = next;
  listeners.forEach((l) => l());
};

export const dismissNotice = (id: number) => publish(notices.filter((n) => n.id !== id));

/** Show a popup. Errors/warnings stay longer so they can be read. */
export function notify(tone: NoticeTone, title: string, message = '', ms?: number) {
  const dup = notices.find((n) => n.tone === tone && n.title === title && n.message === message);
  if (dup) dismissNotice(dup.id);
  const id = nextId++;
  publish([...notices, { id, tone, title, message }].slice(-4));
  setTimeout(() => dismissNotice(id), ms ?? (tone === 'error' ? 12000 : tone === 'warning' ? 9000 : 5000));
}

/**
 * Turns ANY thrown value into a clear popup:
 *  - server errors carry {title, code} (see sendApiError in server.ts)
 *  - Google Sheets / Drive errors carry an HTTP status
 *  - browser errors ("Failed to fetch") become a "server unreachable" message
 */
export function notifyError(err: any, fallbackTitle = 'Something went wrong', fallbackMessage = '') {
  if (err?.name === 'AbortError') return;
  const status: number = Number(err?.status) || 0;
  const raw = String(err?.message || '');
  let title: string = err?.title || fallbackTitle;
  let message = raw || fallbackMessage || 'Please try again.';

  if (/failed to fetch|networkerror|load failed/i.test(raw)) {
    title = 'Cannot reach the server';
    message = 'Check your internet connection and make sure the app server (npm run dev) is still running, then try again.';
  } else if (!err?.code && status) {
    if (status === 403) {
      title = 'Google denied access';
      message = `${raw ? raw + ' — ' : ''}Make sure you allowed Sheets and Drive access when signing in, and that the Google Sheets and Drive APIs are enabled for your project.`;
    } else if (status === 404) {
      title = 'Not found in Google';
      message = 'The spreadsheet, folder or file was not found. It may have been deleted or you may not have access.';
    } else if (status === 429) {
      title = 'Google rate limit';
      message = 'Too many requests to Google right now. Wait a minute and try again.';
    } else if (status >= 500) {
      title = 'Google is having trouble';
      message = 'Google returned a server error. Please try again in a moment.';
    }
  }
  notify('error', title, message);
}

export function Toaster() {
  const list = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => notices
  );

  const styles: Record<NoticeTone, { box: string; Icon: typeof Info }> = {
    success: { box: 'border-teal-200 bg-teal-50 text-teal-900', Icon: CheckCircle2 },
    error: { box: 'border-red-200 bg-red-50 text-red-900', Icon: AlertCircle },
    warning: { box: 'border-amber-200 bg-amber-50 text-amber-900', Icon: AlertTriangle },
    info: { box: 'border-sky-200 bg-sky-50 text-sky-900', Icon: Info },
  };

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-4 top-4 z-[100] flex w-[min(92vw,380px)] flex-col gap-2"
    >
      {list.map((n) => {
        const { box, Icon } = styles[n.tone];
        return (
          <div
            key={n.id}
            role={n.tone === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto flex items-start gap-2.5 rounded-lg border px-3.5 py-3 shadow-lg ${box}`}
          >
            <Icon className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold leading-snug">{n.title}</p>
              {n.message && <p className="mt-0.5 text-xs leading-relaxed opacity-90">{n.message}</p>}
            </div>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => dismissNotice(n.id)}
              className="shrink-0 rounded p-0.5 opacity-60 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
