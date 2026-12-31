import type {
  ApplicationStatus,
  ExtractedApplicantCopy,
  JobRecord,
  PaymentStatus,
} from '../types';
import {
  parseDriveLinksFromNotes,
  stripDriveNotes,
  type ParsedDriveLink,
} from './googleDrive';

export const PAYMENT_WINDOW_HOURS = 72;

export interface DeadlineInfo {
  label: string;
  urgent: boolean;
  expired: boolean;
  daysLeft: number;
  hasTime?: boolean;
  formattedTime?: string;
}

export interface ParsedSchedule {
  date: string; // YYYY-MM-DD
  time: string | null; // HH:mm (24h BST)
  hasTime: boolean;
  ms: number; // UTC ms corresponding to BST moment (or end-of-day BST if date-only)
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

export const APP_TIMEZONE = 'Asia/Dhaka';
const BST_OFFSET_MS = 6 * 60 * 60 * 1000;

export function getTodayBstDateString(nowMs = Date.now()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: APP_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(nowMs));
  } catch {
    // Fallback to fixed UTC+6 offset if Intl timezone data is unavailable
    return new Date(nowMs + BST_OFFSET_MS).toISOString().slice(0, 10);
  }
}

function parseYmdToUtcMs(ymd: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const verify = new Date(ms);
  if (
    verify.getUTCFullYear() !== year ||
    verify.getUTCMonth() !== month - 1 ||
    verify.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

export function formatTime12h(hhmm: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return hhmm;
  const h24 = Number(match[1]);
  const min = match[2];
  if (h24 < 0 || h24 > 23) return hhmm;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${min} ${period}`;
}

/**
 * Parses either "YYYY-MM-DD" or "YYYY-MM-DD HH:mm" (or ISO "YYYY-MM-DDTHH:mm[:ss]")
 * strictly as Bangladesh Standard Time (Asia/Dhaka, UTC+6).
 */
export function parseScheduleDateTime(raw: string): ParsedSchedule | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(cleaned);
  if (!match) return null;
  const datePart = match[1];
  const dayUtcMs = parseYmdToUtcMs(datePart);
  if (dayUtcMs === null) return null;

  if (match[2] !== undefined && match[3] !== undefined) {
    const hour = Number(match[2]);
    const minute = Number(match[3]);
    const second = match[4] !== undefined ? Number(match[4]) : 0;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
      return null;
    }
    const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    const bstInstantMs =
      dayUtcMs + (hour * 3600 + minute * 60 + second) * 1000 - BST_OFFSET_MS;
    return { date: datePart, time: timeStr, hasTime: true, ms: bstInstantMs };
  }

  // Date-only: treat as 23:59:59.999 BST
  return {
    date: datePart,
    time: null,
    hasTime: false,
    ms: dayUtcMs + 86400000 - 1 - BST_OFFSET_MS,
  };
}

export function formatScheduleDisplay(raw: string): string {
  const parsed = parseScheduleDateTime(raw);
  if (!parsed) return raw.trim();
  if (!parsed.hasTime || !parsed.time) return parsed.date;
  return `${parsed.date} · ${formatTime12h(parsed.time)}`;
}

export function getDeadlineInfo(endDate: string, nowMs = Date.now()): DeadlineInfo | null {
  const parsed = parseScheduleDateTime(endDate);
  if (!parsed) return null;

  if (parsed.hasTime && parsed.time) {
    const diffMs = parsed.ms - nowMs;
    const formattedTime = formatTime12h(parsed.time);
    if (diffMs <= 0) {
      const absMinutes = Math.max(1, Math.floor(Math.abs(diffMs) / 60000));
      const absHours = Math.floor(absMinutes / 60);
      if (absHours < 1) {
        return {
          label: `Closed ${absMinutes}m ago`,
          urgent: false,
          expired: true,
          daysLeft: -1,
          hasTime: true,
          formattedTime,
        };
      }
      if (absHours < 24) {
        return {
          label: `Closed ${absHours}h ago`,
          urgent: false,
          expired: true,
          daysLeft: -1,
          hasTime: true,
          formattedTime,
        };
      }
      const absDays = Math.floor(absHours / 24);
      return {
        label: `Closed ${absDays}d ago`,
        urgent: false,
        expired: true,
        daysLeft: -absDays,
        hasTime: true,
        formattedTime,
      };
    }

    const totalMinutes = Math.ceil(diffMs / 60000);
    const hoursLeft = Math.floor(totalMinutes / 60);
    const minutesLeft = totalMinutes % 60;

    if (hoursLeft < 1) {
      return {
        label: `${totalMinutes}m left`,
        urgent: true,
        expired: false,
        daysLeft: 0,
        hasTime: true,
        formattedTime,
      };
    }
    if (hoursLeft < 24) {
      return {
        label: minutesLeft > 0 ? `${hoursLeft}h ${minutesLeft}m left` : `${hoursLeft}h left`,
        urgent: true,
        expired: false,
        daysLeft: 0,
        hasTime: true,
        formattedTime,
      };
    }

    const days = Math.floor(hoursLeft / 24);
    const remHours = hoursLeft % 24;
    if (days <= 5) {
      return {
        label: remHours > 0 ? `${days}d ${remHours}h left` : `${days}d left`,
        urgent: true,
        expired: false,
        daysLeft: days,
        hasTime: true,
        formattedTime,
      };
    }
    return {
      label: `${days}d left`,
      urgent: false,
      expired: false,
      daysLeft: days,
      hasTime: true,
      formattedTime,
    };
  }

  // Date-only fallback: compare exact calendar dates in Asia/Dhaka (BST)
  const endDayMs = parseYmdToUtcMs(parsed.date);
  const todayDayMs = parseYmdToUtcMs(getTodayBstDateString(nowMs));
  if (endDayMs === null || todayDayMs === null) return null;
  const diffDays = Math.round((endDayMs - todayDayMs) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) {
    return {
      label: `Closed ${Math.abs(diffDays)}d ago`,
      urgent: false,
      expired: true,
      daysLeft: diffDays,
      hasTime: false,
    };
  }
  if (diffDays === 0) {
    return { label: 'Closes today', urgent: true, expired: false, daysLeft: 0, hasTime: false };
  }
  if (diffDays <= 5) {
    return {
      label: `${diffDays}d left`,
      urgent: true,
      expired: false,
      daysLeft: diffDays,
      hasTime: false,
    };
  }
  return {
    label: `${diffDays}d left`,
    urgent: false,
    expired: false,
    daysLeft: diffDays,
    hasTime: false,
  };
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
      label: `${deadline.label} · Critical`,
      rowClass: 'bg-red-50/90 hover:bg-red-100/60',
      dotClass: 'bg-red-600',
      textClass: 'text-red-700 font-semibold',
    };
  }
  if (deadline.daysLeft <= 3) {
    return {
      level: 'urgent',
      label: `${deadline.label} · Urgent`,
      rowClass: 'bg-amber-50/85 hover:bg-amber-100/55',
      dotClass: 'bg-amber-500',
      textClass: 'text-amber-800 font-semibold',
    };
  }
  if (deadline.daysLeft <= 7) {
    return {
      level: 'soon',
      label: `${deadline.label} · Soon`,
      rowClass: 'bg-yellow-50/70 hover:bg-yellow-100/50',
      dotClass: 'bg-yellow-500',
      textClass: 'text-amber-700 font-medium',
    };
  }
  return {
    level: 'safe',
    label: `${deadline.label} · Open`,
    rowClass: 'bg-emerald-50/35 hover:bg-emerald-50/65',
    dotClass: 'bg-emerald-500',
    textClass: 'text-emerald-800 font-medium',
  };
}

export function hasConfirmedApplicationProof(
  job: Pick<JobRecord, 'notes' | 'userId'>
): boolean {
  const hasUid = Boolean((job.userId || '').trim());
  const hasUploadedDoc = parseDriveLinksFromNotes(job.notes || '').some(
    (link) => link.kind !== 'folder'
  );
  return hasUid || hasUploadedDoc;
}

/**
 * Parses an Applied Timestamp safely:
 * - Full ISO strings with Z or ±HH:MM offset use standard Date.parse.
 * - Bare dates/times like "2026-12-26 15:22:30" are parsed strictly as BST (UTC+6).
 */
export function parseAppliedTimestampMs(raw: string): number | null {
  const cleaned = (raw || '').trim();
  if (!cleaned) return null;
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(cleaned)) {
    const ms = new Date(cleaned).getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  const bstParsed = parseScheduleDateTime(cleaned);
  if (bstParsed) return bstParsed.ms;
  const fallback = new Date(cleaned).getTime();
  return Number.isNaN(fallback) ? null : fallback;
}

export function isLikelyAutoStampedAppliedAt(
  job: Pick<JobRecord, 'appliedAt' | 'updatedAt'> & Partial<Pick<JobRecord, 'notes' | 'userId'>>
): boolean {
  if (!job.appliedAt.trim()) return false;
  if (
    job.notes !== undefined &&
    job.userId !== undefined &&
    hasConfirmedApplicationProof({ notes: job.notes, userId: job.userId })
  ) {
    return false;
  }
  const appliedMs = parseAppliedTimestampMs(job.appliedAt);
  const updatedMs = parseAppliedTimestampMs(job.updatedAt);
  if (appliedMs === null || updatedMs === null) return false;
  // Pre-fix rows stamped appliedAt === updatedAt at the exact moment of scraping/saving
  return Math.abs(appliedMs - updatedMs) <= 5000;
}

export function getPaymentWindowInfo(
  job: Pick<JobRecord, 'status' | 'paymentStatus' | 'appliedAt' | 'updatedAt' | 'endDate'> &
    Partial<Pick<JobRecord, 'notes' | 'userId'>>,
  nowMs = Date.now()
): PaymentWindowInfo | null {
  const effectiveStatus = getEffectiveStatus(job, nowMs);
  const payLower = (job.paymentStatus || '').trim().toLowerCase();
  if (payLower === 'paid') return null;
  if (
    effectiveStatus === 'Paid & Confirmed' ||
    effectiveStatus === 'Admit Card Ready' ||
    effectiveStatus === 'Exam Done' ||
    effectiveStatus === 'Expired' ||
    effectiveStatus === 'Past Deadline - Needs Setup'
  ) {
    return null;
  }
  if (
    job.notes &&
    parseDriveLinksFromNotes(job.notes).some((l) => l.kind === 'paid' || l.kind === 'admit')
  ) {
    return null;
  }

  const needsPaymentCountdown =
    effectiveStatus === 'Applied - Payment Pending' ||
    job.paymentStatus === 'Pending' ||
    Boolean(job.appliedAt.trim());

  if (!needsPaymentCountdown) return null;

  const anchorStr = job.appliedAt.trim();
  if (!anchorStr) return null;

  // Ignore old pre-fix rows where appliedAt was auto-stamped at scrape time with no PDF/User ID
  if (isLikelyAutoStampedAppliedAt(job)) {
    return null;
  }

  const anchorMs = parseAppliedTimestampMs(anchorStr);
  if (anchorMs === null) return null;

  if (anchorMs - nowMs > 5 * 60 * 1000) {
    return {
      hoursLeft: 0,
      minutesLeft: 0,
      label: 'Applied time is in the future — fix it',
      overdue: false,
      urgent: true,
      critical: true,
      deadlineIso: new Date(anchorMs + PAYMENT_WINDOW_HOURS * 60 * 60 * 1000).toISOString(),
    };
  }

  const deadlineMs = anchorMs + PAYMENT_WINDOW_HOURS * 60 * 60 * 1000;
  const diffMs = deadlineMs - nowMs;

  if (diffMs <= 0) {
    const overdueHours = Math.floor(Math.abs(diffMs) / (1000 * 60 * 60));
    return {
      hoursLeft: 0,
      minutesLeft: 0,
      label: `Payment time ended ${overdueHours}h ago`,
      overdue: true,
      urgent: true,
      critical: true,
      deadlineIso: new Date(deadlineMs).toISOString(),
    };
  }

  const totalSeconds = Math.floor(diffMs / 1000);
  const hoursLeft = Math.floor(totalSeconds / 3600);
  const minutesLeft = Math.floor(totalSeconds / 60) % 60;
  const secondsLeft = totalSeconds % 60;

  return {
    hoursLeft,
    minutesLeft,
    label: `${hoursLeft}h ${String(minutesLeft).padStart(2, '0')}m ${String(secondsLeft).padStart(2, '0')}s left to pay`,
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
  payment?: PaymentWindowInfo;
  endDate?: string;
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
          ? `${payWin.label} — if you paid, add the Password / Key`
          : `${payWin.label} (72h rule)`,
        payment: payWin,
        endDate: job.endDate,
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
          message: deadline.hasTime
            ? `Application closes in ${deadline.label.replace(/ left$/, '')} (${formatScheduleDisplay(job.endDate)} BST)`
            : deadline.daysLeft === 0
              ? 'Application closes today'
              : `Application closes in ${deadline.daysLeft}d (${job.endDate})`,
          endDate: job.endDate,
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

const GENERIC_POST_WORDS = new Set([
  'and', 'the', 'for', 'with', 'post', 'grade', 'class', 'level', 'part',
  'assistant', 'sub', 'deputy', 'junior', 'senior', 'chief', 'general', 'additional', 'associate', 'officer',
  'সহকারী', 'সহকারি', 'উপ', 'জুনিয়র', 'জুনিয়র', 'সিনিয়র', 'সিনিয়র', 'প্রধান', 'সাধারণ', 'কর্মকর্তা', 'পদে', 'পদ',
]);

const GENERIC_ORG_WORDS = new Set([
  'ministry', 'of', 'the', 'and', 'for', 'bangladesh', 'govt', 'government', 'people', 'republic',
  'department', 'directorate', 'division', 'office', 'authority', 'board', 'corporation', 'commission', 'limited', 'ltd', 'plc', 'bank',
  'গণপ্রজাতন্ত্রী', 'বাংলাদেশ', 'সরকার', 'মন্ত্রণালয়', 'মন্ত্রণালয়', 'অধিদপ্তর', 'বিভাগ', 'দপ্তর', 'কর্পোরেশন', 'বোর্ড', 'কর্তৃপক্ষ', 'লিমিটেড', 'ব্যাংক',
]);

export function isPaidOrBeyondStage(status: string, paymentStatus: string): boolean {
  return (
    paymentStatus === 'Paid' ||
    status === 'Paid & Confirmed' ||
    status === 'Admit Card Ready' ||
    status === 'Exam Done'
  );
}

export function normalizePasswordValue(raw: string): string {
  const trimmed = (raw || '').trim();
  return /^(n\/?a|none|-+)$/i.test(trimmed) ? '' : trimmed;
}

export type DeadlineWindowState = 'unknown' | 'active' | 'grace_72h' | 'over_72h';

export interface CircularDeadlineAssessment {
  state: DeadlineWindowState;
  expired: boolean;
  over72h: boolean;
  hoursSinceClose: number;
  elapsedLabel: string;
  paymentCutoffLabel: string;
  summary: string;
}

export function assessCircularDeadline(
  endDate: string,
  nowMs = Date.now()
): CircularDeadlineAssessment {
  const parsed = parseScheduleDateTime(endDate);
  if (!parsed) {
    return {
      state: 'unknown',
      expired: false,
      over72h: false,
      hoursSinceClose: 0,
      elapsedLabel: '',
      paymentCutoffLabel: '',
      summary: '',
    };
  }
  const diffMs = nowMs - parsed.ms;
  if (diffMs <= 0) {
    return {
      state: 'active',
      expired: false,
      over72h: false,
      hoursSinceClose: 0,
      elapsedLabel: '',
      paymentCutoffLabel: '',
      summary: '',
    };
  }

  const hoursSinceClose = diffMs / (1000 * 60 * 60);
  const absMinutes = Math.max(1, Math.floor(diffMs / 60000));
  const absHours = Math.floor(absMinutes / 60);
  const absDays = Math.floor(absHours / 24);
  const elapsedLabel =
    absHours < 1
      ? `${absMinutes}m ago`
      : absHours < 24
        ? `${absHours}h ago`
        : absDays === 1
          ? `1d ${absHours % 24}h ago`
          : `${absDays}d ago`;

  const cutoffMs = parsed.ms + PAYMENT_WINDOW_HOURS * 60 * 60 * 1000;
  let paymentCutoffLabel = '';
  try {
    paymentCutoffLabel = new Date(cutoffMs).toLocaleString('en-GB', {
      timeZone: APP_TIMEZONE,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    paymentCutoffLabel = new Date(cutoffMs + BST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');
  }

  if (hoursSinceClose > PAYMENT_WINDOW_HOURS) {
    return {
      state: 'over_72h',
      expired: true,
      over72h: true,
      hoursSinceClose,
      elapsedLabel,
      paymentCutoffLabel,
      summary: `Deadline passed ${elapsedLabel} (more than 72h ago). Cannot save in Studying or Applied - Payment Pending — use "Past Deadline - Needs Setup", "Paid & Confirmed" (with Password), or "Expired".`,
    };
  }

  return {
    state: 'grace_72h',
    expired: true,
    over72h: false,
    hoursSinceClose,
    elapsedLabel,
    paymentCutoffLabel,
    summary: `Deadline passed ${elapsedLabel}. Cannot save in Studying stage — pick "Applied - Payment Pending", "Past Deadline - Needs Setup", "Paid & Confirmed", or "Expired". (Exact 72h payment timer is confirmed from your Unpaid PDF.)`,
  };
}

export function getStageRank(status: string): number {
  switch (status) {
    case 'Studying':
      return 0;
    case 'Past Deadline - Needs Setup':
      return 0.5;
    case 'Applied - Payment Pending':
      return 1;
    case 'Paid & Confirmed':
      return 2;
    case 'Admit Card Ready':
      return 3;
    case 'Exam Done':
      return 4;
    case 'Expired':
      return -1;
    default:
      return 0;
  }
}

export interface StageRollbackImpact {
  isRollback: boolean;
  fromStatus: string;
  toStatus: string;
  fromRank: number;
  toRank: number;
  docsToTrash: ParsedDriveLink[];
  notePrefixesToStrip: string[];
  clearsUserId: boolean;
  clearsPassword: boolean;
  clearsPaymentRef: boolean;
  clearsAppliedAt: boolean;
  stopsPaymentAlerts: boolean;
  riskLevel: 'high' | 'critical';
  consequences: string[];
}

export function analyzeStageRollback(
  previous: JobRecord | null | undefined,
  nextStatus: string
): StageRollbackImpact | null {
  if (!previous) return null;
  const fromStatus = previous.status;
  if (fromStatus === nextStatus) return null;
  const fromRank = getStageRank(fromStatus);
  const toRank = getStageRank(nextStatus);

  const isBackward = fromRank >= 1 && toRank >= 0 && toRank < fromRank;
  const isArchivingApplied = fromRank >= 1 && nextStatus === 'Expired';
  if (!isBackward && !isArchivingApplied) return null;

  const fileLinks = parseDriveLinksFromNotes(previous.notes).filter((l) => l.kind !== 'folder');
  let docsToTrash: ParsedDriveLink[] = [];
  let notePrefixesToStrip: string[] = [];
  let clearsUserId = false;
  let clearsPassword = false;
  let clearsPaymentRef = false;
  let clearsAppliedAt = false;

  if (nextStatus === 'Studying' || nextStatus === 'Expired') {
    docsToTrash = fileLinks;
    notePrefixesToStrip = [
      'Applicant Copy (Unpaid)',
      'Applicant Copy (Paid)',
      'Admit Card',
      'Application Document',
      'Fee Deadline',
      'Payment SMS',
      'Exam Info',
    ];
    clearsUserId = Boolean(previous.userId.trim());
    clearsPassword = Boolean(previous.password.trim());
    clearsPaymentRef = Boolean(previous.paymentRef.trim());
    clearsAppliedAt = Boolean(previous.appliedAt.trim());
  } else if (nextStatus === 'Applied - Payment Pending' || nextStatus === 'Past Deadline - Needs Setup') {
    docsToTrash = fileLinks.filter((l) => l.kind === 'paid' || l.kind === 'admit');
    notePrefixesToStrip = ['Applicant Copy (Paid)', 'Admit Card', 'Exam Info'];
    clearsPassword = Boolean(previous.password.trim());
    clearsPaymentRef = Boolean(previous.paymentRef.trim());
  } else if (nextStatus === 'Paid & Confirmed') {
    docsToTrash = fileLinks.filter((l) => l.kind === 'admit');
    notePrefixesToStrip = ['Admit Card', 'Exam Info'];
  }

  const stopsPaymentAlerts =
    fromStatus === 'Applied - Payment Pending' &&
    (nextStatus === 'Studying' || nextStatus === 'Expired');

  const consequences: string[] = [];
  if (docsToTrash.length > 0) {
    consequences.push(
      `Moves ${docsToTrash.length} stored PDF file${docsToTrash.length > 1 ? 's' : ''} (${docsToTrash
        .map((d) => d.label)
        .join(', ')}) to Google Drive Trash and removes the links from this row.`
    );
  }
  if (clearsUserId) {
    consequences.push(`Clears saved User ID "${previous.userId.trim()}" from the Ledger row.`);
  }
  if (clearsPaymentRef) {
    consequences.push(`Clears saved Payment Ref / TxID "${previous.paymentRef.trim()}".`);
  }
  if (clearsPassword) {
    consequences.push('Clears the saved post-payment Password / Key.');
  }
  if (clearsAppliedAt) {
    consequences.push('Clears the Applied Timestamp (resets the 72-hour payment tracking history).');
  }
  if (stopsPaymentAlerts) {
    consequences.push('Stops unpaid 72-hour payment alert reminders for this application.');
  }
  if (!consequences.length) {
    consequences.push(
      `Moves this application backward from "${fromStatus}" to "${nextStatus}". Make sure this is not accidental.`
    );
  }

  const riskLevel: 'high' | 'critical' =
    docsToTrash.length > 0 || clearsUserId || clearsPassword || clearsPaymentRef || nextStatus === 'Studying'
      ? 'critical'
      : 'high';

  return {
    isRollback: true,
    fromStatus,
    toStatus: nextStatus,
    fromRank,
    toRank,
    docsToTrash,
    notePrefixesToStrip,
    clearsUserId,
    clearsPassword,
    clearsPaymentRef,
    clearsAppliedAt,
    stopsPaymentAlerts,
    riskLevel,
    consequences,
  };
}

export function applyRollbackCleanup(
  target: JobRecord,
  impact: StageRollbackImpact,
  trashedDocLabels: string[]
): JobRecord {
  const nextPayment =
    impact.toStatus === 'Studying' ||
    impact.toStatus === 'Expired' ||
    impact.toStatus === 'Past Deadline - Needs Setup'
      ? 'Unpaid'
      : impact.toStatus === 'Applied - Payment Pending'
        ? 'Pending'
        : impact.toStatus === 'Paid & Confirmed'
          ? 'Paid'
          : target.paymentStatus;

  const cleanedNotes = stripDriveNotes(target.notes, impact.notePrefixesToStrip);
  const auditParts: string[] = [];
  if (trashedDocLabels.length > 0) auditParts.push(`trashed ${trashedDocLabels.join(', ')}`);
  if (impact.clearsUserId) auditParts.push('cleared User ID');
  if (impact.clearsPassword) auditParts.push('cleared Password');
  if (impact.clearsPaymentRef) auditParts.push('cleared TxID');
  if (impact.clearsAppliedAt) auditParts.push('cleared Applied At');
  const stamp = new Date().toISOString().slice(0, 10);
  const auditLine = `Rollback (${stamp}): ${impact.fromStatus} -> ${impact.toStatus}${
    auditParts.length ? ` (${auditParts.join(', ')})` : ''
  }`;
  const finalNotes = cleanedNotes ? `${cleanedNotes}\n${auditLine}` : auditLine;

  return {
    ...target,
    status: impact.toStatus as ApplicationStatus,
    paymentStatus: nextPayment,
    userId: impact.clearsUserId ? '' : target.userId,
    password: impact.clearsPassword ? '' : target.password,
    paymentRef: impact.clearsPaymentRef ? '' : target.paymentRef,
    appliedAt: impact.clearsAppliedAt ? '' : target.appliedAt,
    notes: finalNotes,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Single cross-check validator used by manual stage edits, circular saves, and Applicant Copy / Admit Card uploads.
 * - `errors`: hard conflicts that must block saving (duplicate User ID on another post, invalid User ID with spaces, Status vs Payment contradiction, missing Password when moving to Paid/Admit/Exam, or Password entered before payment).
 * - `warnings`: missing User ID / payment ref on manual stage changes, legacy Paid rows without a saved password during unrelated edits, overwriting a saved User ID, or PDF-vs-row post / User ID / payment mismatches.
 */
export function validateJobCrossCheck(
  target: Pick<
    JobRecord,
    'postName' | 'organization' | 'status' | 'paymentStatus' | 'paymentRef' | 'userId' | 'password' | 'notes'
  > & { id?: string; rowNumber?: number; endDate?: string; appliedAt?: string },
  allJobs: JobRecord[],
  opts?: { previous?: JobRecord | null; extractedDoc?: ExtractedApplicantCopy | null }
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  const rawUid = target.userId.trim();
  const uid = /^(n\/?a|none|-+)$/i.test(rawUid) ? '' : rawUid.toUpperCase();
  const prevRaw = (opts?.previous?.userId || '').trim();
  const prevUid = /^(n\/?a|none|-+)$/i.test(prevRaw) ? '' : prevRaw.toUpperCase();
  const pwd = normalizePasswordValue(target.password);

  if (rawUid && /\s/.test(rawUid)) {
    errors.push('User ID cannot contain spaces — enter only the ID code (for example, ZKGW2VDL).');
  }

  if (uid.length >= 3) {
    const dup = allJobs.find((j) => {
      const sameRow =
        (target.rowNumber && j.rowNumber === target.rowNumber) ||
        (target.id && j.id === target.id);
      return !sameRow && j.userId.trim().toUpperCase() === uid;
    });
    if (dup) {
      errors.push(
        `User ID "${uid}" already belongs to another job post: "${dup.postName}"${
          dup.organization ? ` (${dup.organization})` : ''
        }. Check that you picked the right job application and User ID.`
      );
    }
  }

  // Past-deadline enforcement on new saves or explicit status/deadline changes
  const deadlineAssessment = assessCircularDeadline(target.endDate || '');
  const statusOrDeadlineChanged =
    !opts?.previous ||
    opts.previous.status !== target.status ||
    (target.endDate !== undefined && opts.previous.endDate !== target.endDate);
  if (deadlineAssessment.expired && statusOrDeadlineChanged) {
    if (target.status === 'Studying') {
      errors.push(deadlineAssessment.summary);
    } else if (
      deadlineAssessment.over72h &&
      target.status === 'Applied - Payment Pending' &&
      !uid &&
      !opts?.extractedDoc
    ) {
      // With a User ID or an uploaded Unpaid PDF the application is proven; the overdue payment warning below applies instead.
      errors.push(deadlineAssessment.summary);
    }
  }

  if (
    (target.status === 'Paid & Confirmed' || target.status === 'Admit Card Ready') &&
    target.paymentStatus !== 'Paid'
  ) {
    errors.push(
      `Status is "${target.status}", so Payment Status must be "Paid" (currently "${target.paymentStatus}").`
    );
  } else if (target.status === 'Applied - Payment Pending' && target.paymentStatus === 'Paid') {
    errors.push(
      'Payment Status is "Paid" while Application Status is still "Applied - Payment Pending". Change status to "Paid & Confirmed", or set Payment Status to "Pending".'
    );
  }

  // PDF uploads fill User ID + Applied At together; manual edits in the pending stage must do the same.
  if (
    target.status === 'Applied - Payment Pending' &&
    target.appliedAt !== undefined &&
    !opts?.extractedDoc
  ) {
    const hasApplied = Boolean(target.appliedAt.trim());
    if (uid && !hasApplied) {
      errors.push(
        'User ID needs an Applied Timestamp — enter the applied time (from the Unpaid PDF) together with the User ID, or upload the Unpaid Applicant Copy.'
      );
    } else if (hasApplied && !uid) {
      errors.push(
        'Applied Timestamp needs a User ID — enter the User ID together with the applied time, or upload the Unpaid Applicant Copy.'
      );
    }
  }

  const appliedMs = target.appliedAt ? parseAppliedTimestampMs(target.appliedAt) : null;
  const circularEndMs = parseScheduleDateTime(target.endDate || '')?.ms ?? null;
  if (appliedMs !== null && appliedMs - Date.now() > 5 * 60 * 1000) {
    errors.push(
      'Applied Timestamp is in the future — enter the actual time you submitted the application (printed on the Unpaid PDF).'
    );
  } else if (appliedMs !== null && circularEndMs !== null && appliedMs > circularEndMs + 60 * 1000) {
    errors.push(
      `Applied Timestamp is after the application deadline (${formatScheduleDisplay(target.endDate || '')} BST), which is impossible. Clear it (leave empty) or upload the Unpaid PDF to set the real apply time.`
    );
  } else if (appliedMs !== null && target.status === 'Applied - Payment Pending') {
    const overdueHours =
      Math.floor((Date.now() - appliedMs) / (60 * 60 * 1000)) - PAYMENT_WINDOW_HOURS;
    if (overdueHours >= 0) {
      warnings.push(
        `The 72h payment window already ended ${overdueHours}h ago. If you already paid, change status to "Paid & Confirmed" and enter your Password / Key; otherwise this application has likely lapsed.`
      );
    }
  }

  const paidStage = isPaidOrBeyondStage(target.status, target.paymentStatus);
  const prevPaidStage = opts?.previous
    ? isPaidOrBeyondStage(opts.previous.status, opts.previous.paymentStatus)
    : false;
  const statusOrPaymentChanged =
    !opts?.previous ||
    opts.previous.status !== target.status ||
    opts.previous.paymentStatus !== target.paymentStatus;

  const rollbackWillClearPassword = Boolean(
    opts?.previous && analyzeStageRollback(opts.previous, target.status)?.clearsPassword
  );
  const isNeedsSetupStage = target.status === 'Past Deadline - Needs Setup';
  if (paidStage && !pwd) {
    if (!opts?.previous || !prevPaidStage || statusOrPaymentChanged) {
      errors.push(
        `Password / Key is required before moving to "${target.status}" (Paid). You only receive the password after payment — enter it to continue.`
      );
    } else {
      warnings.push(
        `This paid application has no Password / Key saved yet. Add it in Status & Keys to keep Admit Card access ready.`
      );
    }
  } else if (!paidStage && pwd && !rollbackWillClearPassword && !isNeedsSetupStage) {
    errors.push(
      'Password / Key cannot be saved before payment is completed. Mark status as "Paid & Confirmed" (and Payment as "Paid") first, or clear the password.'
    );
  }

  const isAppliedStage =
    target.status === 'Applied - Payment Pending' ||
    target.status === 'Paid & Confirmed' ||
    target.status === 'Admit Card Ready' ||
    target.status === 'Exam Done';
  const hasDriveDoc =
    Boolean(opts?.extractedDoc) ||
    parseDriveLinksFromNotes(target.notes || '').some((link) => link.kind !== 'folder');

  if (isAppliedStage && !uid) {
    warnings.push(
      `No User ID is set for "${target.postName || 'this post'}"${
        !hasDriveDoc ? ' (and no Applicant Copy PDF is uploaded)' : ''
      }. Most portals require the User ID to pay fees and download the Admit Card.`
    );
  }
  if (
    target.status === 'Paid & Confirmed' &&
    !target.paymentRef.trim() &&
    !opts?.extractedDoc &&
    !/Applicant Copy \(Paid\)/i.test(target.notes || '')
  ) {
    warnings.push('Marked as "Paid & Confirmed" without a Payment Reference (TxID) or Paid Copy PDF.');
  }

  if (prevUid && prevUid !== uid && !opts?.extractedDoc) {
    warnings.push(
      uid
        ? `Replaces the saved User ID on "${target.postName}" ("${prevUid}" -> "${uid}"). Make sure it belongs to this post.`
        : `Clears the previously saved User ID "${prevUid}" from "${target.postName}".`
    );
  }

  const ext = opts?.extractedDoc;
  if (ext) {
    const extUid = ext.userId.trim().toUpperCase();
    if (prevUid && extUid && prevUid !== extUid) {
      warnings.push(
        `User ID mismatch: this row has "${prevUid}" saved, while the uploaded PDF shows "${extUid}". Verify you picked the right PDF and job post.`
      );
    } else if (extUid && uid && extUid !== uid) {
      warnings.push(`Typed User ID "${uid}" differs from "${extUid}" printed on the uploaded PDF.`);
    }

    const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const docPosts = [ext.postName, ext.postNameEnglish, ext.postNameBangla].map(norm).filter(Boolean);
    const rowPost = norm(target.postName);

    if (docPosts.length > 0 && rowPost) {
      const rowSpecific = rowPost.split(' ').filter((w) => w.length >= 2 && !GENERIC_POST_WORDS.has(w));
      const matched = docPosts.some((dp) => {
        if (dp === rowPost || dp.includes(rowPost) || rowPost.includes(dp)) return true;
        const dpSpecific = dp.split(' ').filter((w) => w.length >= 2 && !GENERIC_POST_WORDS.has(w));
        if (!dpSpecific.length || !rowSpecific.length) return false;
        const hits = dpSpecific.filter((w) => rowSpecific.some((rw) => rw === w || (w.length >= 4 && (rw.includes(w) || w.includes(rw))))).length;
        return hits / Math.min(dpSpecific.length, rowSpecific.length) >= 0.5;
      });
      if (!matched) {
        warnings.push(
          `Job post mismatch: the PDF says "${
            ext.postName || ext.postNameEnglish || ext.postNameBangla
          }", while the selected sheet row is "${target.postName}".`
        );
      }
    }

    const docOrg = norm(ext.organization);
    const rowOrg = norm(target.organization);
    if (docOrg && rowOrg && !docOrg.includes(rowOrg) && !rowOrg.includes(docOrg) && !(prevUid && extUid && prevUid === extUid)) {
      const dWords = docOrg.split(' ').filter((w) => w.length >= 3 && !GENERIC_ORG_WORDS.has(w));
      const rWords = rowOrg.split(' ').filter((w) => w.length >= 3 && !GENERIC_ORG_WORDS.has(w));
      if (dWords.length > 0 && rWords.length > 0 && !dWords.some((w) => rWords.includes(w))) {
        warnings.push(
          `Organization mismatch: PDF header shows "${ext.organization}", while the selected row is "${target.organization}".`
        );
      }
    }

    if (
      (ext.documentType === 'applicant_unpaid' || ext.paymentStatus === 'Unpaid') &&
      target.paymentStatus === 'Paid'
    ) {
      warnings.push(
        'This PDF was detected as UNPAID, while Payment Status is set to "Paid". Upload the Paid Copy or set Payment Status to "Pending".'
      );
    }
  }

  return { errors, warnings };
}
