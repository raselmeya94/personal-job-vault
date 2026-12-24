import { AlertOctagon, Clock } from 'lucide-react';
import { PAYMENT_WINDOW_HOURS, type PaymentWindowInfo } from '../lib/deadlines';

const WINDOW_MS = PAYMENT_WINDOW_HOURS * 60 * 60 * 1000;

const TONES = {
  safe: { box: 'border-emerald-200 bg-emerald-50 text-emerald-800', bar: 'bg-emerald-500', unit: 'text-emerald-600/80' },
  warn: { box: 'border-amber-300 bg-amber-50 text-amber-900', bar: 'bg-amber-500', unit: 'text-amber-700/80' },
  critical: { box: 'border-red-300 bg-red-50 text-red-800', bar: 'bg-red-500', unit: 'text-red-600/80' },
  overdue: { box: 'border-red-700 bg-red-700 text-white', bar: 'bg-red-300', unit: 'text-red-100' },
} as const;

/**
 * Live 72h payment countdown (hours / minutes / seconds blocks + elapsed progress bar).
 * Re-renders with its parent, which ticks once per second.
 */
export function PaymentCountdown({ info }: { info: PaymentWindowInfo }) {
  const msLeft = new Date(info.deadlineIso).getTime() - Date.now();
  const futureStamp = msLeft > WINDOW_MS + 1000;
  const tone = TONES[info.overdue ? 'overdue' : info.critical ? 'critical' : info.urgent ? 'warn' : 'safe'];
  const pct = info.overdue ? 100 : Math.min(100, Math.max(0, 100 - (msLeft / WINDOW_MS) * 100));
  const secs = Math.max(0, Math.floor(msLeft / 1000));
  const parts: Array<[string, string]> = [
    [String(Math.floor(secs / 3600)), 'h'],
    [String(Math.floor(secs / 60) % 60).padStart(2, '0'), 'm'],
    [String(secs % 60).padStart(2, '0'), 's'],
  ];

  return (
    <div
      title={`Payment deadline: ${new Date(info.deadlineIso).toLocaleString('en-GB', {
        timeZone: 'Asia/Dhaka',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      })} BST`}
      className={`w-full min-w-[150px] max-w-[230px] overflow-hidden rounded-lg border px-2.5 pb-1.5 pt-1.5 ${tone.box} ${
        info.critical && !futureStamp ? 'shadow-sm' : ''
      }`}
    >
      {info.overdue || futureStamp ? (
        <p className="flex items-center gap-1.5 text-[11px] font-semibold leading-tight">
          <AlertOctagon className={`h-3.5 w-3.5 shrink-0 ${info.overdue ? 'animate-pulse' : ''}`} />
          {info.label}
        </p>
      ) : (
        <p className="flex items-center gap-2 font-mono font-tabular">
          <Clock className={`h-3.5 w-3.5 shrink-0 ${info.critical ? 'animate-pulse' : ''}`} />
          <span className="flex items-baseline gap-1.5">
            {parts.map(([value, unit]) => (
              <span key={unit} className="flex items-baseline">
                <span className="text-base font-bold leading-none">{value}</span>
                <span className={`ml-0.5 text-[10px] font-medium ${tone.unit}`}>{unit}</span>
              </span>
            ))}
          </span>
          <span className={`ml-auto text-[10px] font-sans font-medium ${tone.unit}`}>left</span>
        </p>
      )}
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-black/10">
        <div className={`h-full rounded-full transition-[width] duration-1000 ${tone.bar}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
