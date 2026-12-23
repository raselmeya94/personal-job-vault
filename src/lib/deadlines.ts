import type { ApplicationStatus, JobRecord } from '../types';

export const PAYMENT_WINDOW_HOURS = 72;

export interface DeadlineInfo {
  label: string;
  urgent: boolean;
  expired: boolean;
  daysLeft: number;
}

export interface PaymentWindowInfo {
  hoursLeft: number;
  minutesLeft: number;
  label: string;
  overdue: boolean;
  urgent: boolean; // <= 24h left or overdue
  critical: boolean; // <= 12h left or overdue
  deadlineIso: string;
}

export type StudyingUrgencyLevel =
  | 'expired'
  | 'critical'
  | 'urgent'
  | 'soon'
  | 'safe'
  | 'unknown';

export interface StudyingUrgencyStyle {
  level: StudyingUrgencyLevel;
  label: string;
  rowClass: string;
  dotClass: string;
  textClass: string;
}

export function getDeadlineInfo(endDate: string, nowMs = Date.now()): DeadlineInfo | null {
  const cleaned = endDate.trim();
  if (!cleaned || !/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return null;
  const end = new Date(`${cleaned}T23:59:59`);
  if (Number.isNaN(end.getTime())) return null;
  const diffDays = Math.ceil((end.getTime() - nowMs) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) {
    return {
      label: `Closed ${Math.abs(diffDays)}d ago`,
      urgent: false,
      expired: true,
      daysLeft: diffDays,
    };
  }
  if (diffDays === 0) {
    return { label: 'Closes today', urgent: true, expired: false, daysLeft: 0 };
  }
  if (diffDays <= 5) {
    return { label: `${diffDays}d left`, urgent: true, expired: false, daysLeft: diffDays };
  }
  return { label: `${diffDays}d left`, urgent: false, expired: false, daysLeft: diffDays };
}

/**
 * Dynamically promotes unapplied Studying rows to Expired once endDate passes,
 * without performing silent writes to the user's Google Sheet.
 */
export function getEffectiveStatus(
  job: Pick<JobRecord, 'status' | 'endDate' | 'appliedAt' | 'paymentStatus'>,
  nowMs = Date.now()
): ApplicationStatus {
  if (
    job.status === 'Studying' &&
    !job.appliedAt.trim() &&
    job.paymentStatus !== 'Paid'
  ) {
    const deadline = getDeadlineInfo(job.endDate, nowMs);
    if (deadline?.expired) {
      return 'Expired';
    }
  }
  return job.status;
}

/**
 * Returns true when an application expired without ever being applied/paid,
 * meaning status and payment updates should be locked.
 */
export function isLockedExpired(
  job: Pick<JobRecord, 'status' | 'endDate' | 'appliedAt' | 'paymentStatus'>,
  nowMs = Date.now()
): boolean {
  const effective = getEffectiveStatus(job, nowMs);
  if (effective !== 'Expired') return false;
  return !job.appliedAt.trim() && job.paymentStatus !== 'Paid';
}

/**
 * Time-based visual alert styling for jobs in the Studying stage.
 */
export function getStudyingUrgencyStyle(
  endDate: string,
  nowMs = Date.now()
): StudyingUrgencyStyle {
  const deadline = getDeadlineInfo(endDate, nowMs);
  if (!deadline) {
    return {
      level: 'unknown',
      label: 'No end date',
      rowClass: 'hover:bg-slate-50/70',
      dotClass: 'bg-slate-300',
      textClass: 'text-slate-500',
    };
  }
  if (deadline.expired) {
    return {
      level: 'expired',
      label: deadline.label,
      rowClass: 'bg-red-50/55 hover:bg-red-50/80',
      dotClass: 'bg-red-500',
      textClass: 'text-red-700 font-medium',
    };
  }
  if (deadline.daysLeft <= 1) {
    return {
      level: 'critical',
      label: deadline.daysLeft === 0 ? 'Closes today · Critical' : '1d left · Critical',
      rowClass: 'bg-red-50/90 hover:bg-red-100/60',
      dotClass: 'bg-red-600',
      textClass: 'text-red-700 font-semibold',
    };
  }
  if (deadline.daysLeft <= 3) {
    return {
      level: 'urgent',
      label: `${deadline.daysLeft}d left · Urgent`,
      rowClass: 'bg-amber-50/85 hover:bg-amber-100/55',
      dotClass: 'bg-amber-500',
      textClass: 'text-amber-800 font-semibold',
    };
  }
  if (deadline.daysLeft <= 7) {
    return {
      level: 'soon',
      label: `${deadline.daysLeft}d left · Soon`,
      rowClass: 'bg-yellow-50/70 hover:bg-yellow-100/50',
      dotClass: 'bg-yellow-500',
      textClass: 'text-amber-700 font-medium',
    };
  }
  return {
    level: 'safe',
    label: `${deadline.daysLeft}d left · Open`,
    rowClass: 'bg-emerald-50/35 hover:bg-emerald-50/65',
    dotClass: 'bg-emerald-500',
    textClass: 'text-emerald-800 font-medium',
  };
}

export function getPaymentWindowInfo(
  job: Pick<JobRecord, 'status' | 'paymentStatus' | 'appliedAt' | 'updatedAt' | 'endDate'>,
  nowMs = Date.now()
): PaymentWindowInfo | null {
  const effectiveStatus = getEffectiveStatus(job, nowMs);
  if (job.paymentStatus === 'Paid') return null;
  if (
    effectiveStatus === 'Paid & Confirmed' ||
    effectiveStatus === 'Admit Card Ready' ||
    effectiveStatus === 'Exam Done' ||
    effectiveStatus === 'Expired'
  ) {
    return null;
  }

  const needsPaymentCountdown =
    effectiveStatus === 'Applied - Payment Pending' ||
    job.paymentStatus === 'Pending' ||
    Boolean(job.appliedAt.trim());

  if (!needsPaymentCountdown) return null;

  const anchorStr = job.appliedAt.trim() || job.updatedAt.trim();
  if (!anchorStr) return null;
  const anchorMs = new Date(anchorStr).getTime();
  if (Number.isNaN(anchorMs)) return null;

  const deadlineMs = anchorMs + PAYMENT_WINDOW_HOURS * 60 * 60 * 1000;
  const diffMs = deadlineMs - nowMs;

  if (diffMs <= 0) {
    const overdueHours = Math.floor(Math.abs(diffMs) / (1000 * 60 * 60));
    return {
      hoursLeft: 0,
      minutesLeft: 0,
      label: overdueHours > 0 ? `72h limit passed (${overdueHours}h ago)` : '72h payment window expired',
      overdue: true,
      urgent: true,
      critical: true,
      deadlineIso: new Date(deadlineMs).toISOString(),
    };
  }

  const totalMinutes = Math.floor(diffMs / (1000 * 60));
  const hoursLeft = Math.floor(totalMinutes / 60);
  const minutesLeft = totalMinutes % 60;

  return {
    hoursLeft,
    minutesLeft,
    label: `${hoursLeft}h ${minutesLeft}m left to pay`,
    overdue: false,
    urgent: hoursLeft <= 24,
    critical: hoursLeft <= 12,
    deadlineIso: new Date(deadlineMs).toISOString(),
  };
}

export interface UrgentAlertItem {
  jobId: string;
  postName: string;
  organization: string;
  kind: 'payment' | 'deadline';
  severity: 'critical' | 'warning';
  message: string;
}

export function collectUrgentAlerts(jobs: JobRecord[], nowMs = Date.now()): UrgentAlertItem[] {
  const alerts: UrgentAlertItem[] = [];

  for (const job of jobs) {
    const payWin = getPaymentWindowInfo(job, nowMs);
    if (payWin) {
      alerts.push({
        jobId: job.id,
        postName: job.postName || 'Untitled post',
        organization: job.organization,
        kind: 'payment',
        severity: payWin.critical ? 'critical' : 'warning',
        message: payWin.overdue
          ? 'Unpaid beyond 72h — verify portal immediately'
          : `${payWin.label} (72h rule)`,
      });
      continue;
    }

    const effectiveStatus = getEffectiveStatus(job, nowMs);
    if (effectiveStatus === 'Studying') {
      const deadline = getDeadlineInfo(job.endDate, nowMs);
      if (deadline && !deadline.expired && deadline.daysLeft <= 3) {
        alerts.push({
          jobId: job.id,
          postName: job.postName || 'Untitled post',
          organization: job.organization,
          kind: 'deadline',
          severity: deadline.daysLeft <= 1 ? 'critical' : 'warning',
          message:
            deadline.daysLeft === 0
              ? 'Application closes today'
              : `Application closes in ${deadline.daysLeft}d (${job.endDate})`,
        });
      }
    }
  }

  return alerts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'critical' ? -1 : 1;
    if (a.kind !== b.kind) return a.kind === 'payment' ? -1 : 1;
    return 0;
  });
}
