import type { JobRecord } from '../types';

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

export function getPaymentWindowInfo(
  job: Pick<JobRecord, 'status' | 'paymentStatus' | 'appliedAt' | 'updatedAt'>,
  nowMs = Date.now()
): PaymentWindowInfo | null {
  if (job.paymentStatus === 'Paid') return null;
  if (job.status === 'Paid & Confirmed' || job.status === 'Admit Card Ready' || job.status === 'Exam Done' || job.status === 'Expired') {
    return null;
  }

  const needsPaymentCountdown =
    job.status === 'Applied - Payment Pending' ||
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

    if (job.status === 'Studying') {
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
