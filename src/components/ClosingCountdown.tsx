import { AlertTriangle, Clock } from 'lucide-react';
import { formatScheduleDisplay, parseScheduleDateTime } from '../lib/deadlines';

interface ClosingCountdownProps {
  endDate?: string;
  fallbackMessage: string;
  severity?: 'critical' | 'warning';
}

/**
 * Live application closing countdown timer (hours / minutes / seconds).
 * Updates live second-by-second with the parent's tick without requiring page refresh.
 */
export function ClosingCountdown({ endDate, fallbackMessage, severity }: ClosingCountdownProps) {
  if (!endDate) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-800">
        <Clock className="h-3.5 w-3.5 shrink-0" />
        {fallbackMessage}
      </span>
    );
  }

  const parsed = parseScheduleDateTime(endDate);
  if (!parsed) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-800">
        <Clock className="h-3.5 w-3.5 shrink-0" />
        {fallbackMessage}
      </span>
    );
  }

  const nowMs = Date.now();
  const diffMs = parsed.ms - nowMs;
  const scheduleFormatted = formatScheduleDisplay(endDate);

  if (diffMs <= 0) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-xs font-semibold text-slate-700">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-slate-500" />
        Application closed ({scheduleFormatted} BST)
      </span>
    );
  }

  const totalSecs = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSecs / 86400);
  const hours = Math.floor((totalSecs % 86400) / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;

  const isUnder3h = diffMs <= 3 * 3600 * 1000;
  const isCritical = severity === 'critical' || diffMs <= 24 * 3600 * 1000;

  const timeString =
    days > 0
      ? `${days}d ${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`
      : `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;

  return (
    <span
      title={`Application deadline: ${scheduleFormatted} BST`}
      className={`inline-flex flex-wrap items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
        isUnder3h
          ? 'border-red-300 bg-red-50 text-red-900 shadow-sm'
          : isCritical
            ? 'border-amber-300 bg-amber-50 text-amber-900'
            : 'border-teal-200 bg-teal-50 text-teal-900'
      }`}
    >
      <Clock className={`h-3.5 w-3.5 shrink-0 ${isUnder3h ? 'animate-pulse text-red-600' : 'text-amber-700'}`} />
      <span>Application closes in</span>
      <span className="font-mono font-bold tracking-tight">{timeString}</span>
      <span className="font-normal opacity-80">({scheduleFormatted} BST)</span>
    </span>
  );
}
