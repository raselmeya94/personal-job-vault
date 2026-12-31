import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  Building2,
  Calendar,
  CalendarDays,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileUp,
  FolderOpen,
  GraduationCap,
  KeyRound,
  ListChecks,
  Lock,
  Pencil,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import {
  APPLICATION_STATUSES,
  PAYMENT_STATUSES,
  type ApplicationStatus,
  type JobRecord,
  type PaymentStatus,
} from '../types';
import {
  analyzeStageRollback,
  assessCircularDeadline,
  collectUrgentAlerts,
  formatScheduleDisplay,
  formatTime12h,
  getDeadlineInfo,
  getEffectiveStatus,
  getPaymentWindowInfo,
  getStudyingUrgencyStyle,
  hasConfirmedApplicationProof,
  isLockedExpired,
  isPaidOrBeyondStage,
  normalizePasswordValue,
  parseAppliedTimestampMs,
  parseScheduleDateTime,
  validateJobCrossCheck,
} from '../lib/deadlines';
import { parseDriveLinksFromNotes } from '../lib/googleDrive';
import {
  formatPaymentInstructionForDisplay,
  parsePaymentMethodFromNotes,
  upsertPaymentMethodInNotes,
} from '../lib/paymentMethods';
import { notify } from '../lib/notify';
import { PaymentCountdown } from './PaymentCountdown';
import { ClosingCountdown } from './ClosingCountdown';

export type LedgerFilterKey = 'all' | 'studying' | 'needs_setup' | 'pending' | 'ready' | 'done';

interface ApplicationsLedgerProps {
  jobs: JobRecord[];
  loading: boolean;
  error: string | null;
  initialFilter?: LedgerFilterKey;
  onRefresh: () => void;
  onOpenExtract: () => void;
  onOpenUploadCopy: (job?: JobRecord | null) => void;
  onRequestUpdate: (updated: JobRecord) => void;
  onRequestDelete: (job: JobRecord) => void;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const BST_STAMP_FORMAT: Intl.DateTimeFormatOptions = {
  timeZone: 'Asia/Dhaka',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
};

function statusPill(status: ApplicationStatus): { pill: string; dot: string } {
  switch (status) {
    case 'Paid & Confirmed':
    case 'Admit Card Ready':
      return { pill: 'bg-emerald-50 text-emerald-800 ring-emerald-200', dot: 'bg-emerald-500' };
    case 'Applied - Payment Pending':
      return { pill: 'bg-amber-50 text-amber-800 ring-amber-200', dot: 'bg-amber-500' };
    case 'Past Deadline - Needs Setup':
      return { pill: 'bg-rose-50 text-rose-800 ring-rose-200', dot: 'bg-rose-500' };
    case 'Expired':
      return { pill: 'bg-red-50 text-red-800 ring-red-200', dot: 'bg-red-500' };
    case 'Exam Done':
      return { pill: 'bg-slate-100 text-slate-700 ring-slate-200', dot: 'bg-slate-400' };
    default:
      return { pill: 'bg-sky-50 text-sky-800 ring-sky-200', dot: 'bg-sky-500' };
  }
}

export function ApplicationsLedger({
  jobs,
  loading,
  error,
  initialFilter = 'all',
  onRefresh,
  onOpenExtract,
  onOpenUploadCopy,
  onRequestUpdate,
  onRequestDelete,
}: ApplicationsLedgerProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<LedgerFilterKey>(initialFilter);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [editingJob, setEditingJob] = useState<JobRecord | null>(null);
  const [previewJob, setPreviewJob] = useState<JobRecord | null>(null);
  const [previewTab, setPreviewTab] = useState<'overview' | 'eligibility' | 'payment' | 'login'>('overview');
  useEffect(() => {
    setPreviewTab('overview');
  }, [previewJob?.id]);
  const [editTab, setEditTab] = useState<'status' | 'details'>('status');
  const [editingFeeDeadline, setEditingFeeDeadline] = useState('');
  const [editingPaymentSteps, setEditingPaymentSteps] = useState('');
  const [showPaymentEditor, setShowPaymentEditor] = useState(false);
  const [saveTried, setSaveTried] = useState(false);
  const [tick, setTick] = useState(0);

  // Re-render every second so the h:m:s payment countdown stays live.
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, []);
  const startPickerRef = useRef<HTMLInputElement | null>(null);
  const endPickerRef = useRef<HTMLInputElement | null>(null);

  const urgentAlerts = useMemo(() => collectUrgentAlerts(jobs), [jobs, tick]);

  const stats = useMemo(() => {
    const total = jobs.length;
    const needsSetup = jobs.filter((j) => getEffectiveStatus(j) === 'Past Deadline - Needs Setup').length;
    const paymentPending = jobs.filter((j) => {
      const eff = getEffectiveStatus(j);
      return (
        eff !== 'Expired' &&
        eff !== 'Past Deadline - Needs Setup' &&
        (eff === 'Applied - Payment Pending' || j.paymentStatus === 'Pending')
      );
    }).length;
    const keysStored = jobs.filter((j) => j.userId.trim() || j.password.trim()).length;
    const dueSoon = jobs.filter((j) => {
      const eff = getEffectiveStatus(j);
      if (eff === 'Exam Done' || eff === 'Expired' || eff === 'Past Deadline - Needs Setup') return false;
      const d = getDeadlineInfo(j.endDate);
      return d && !d.expired && d.urgent;
    }).length;
    return { total, needsSetup, paymentPending, keysStored, dueSoon };
  }, [jobs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return jobs.filter((job) => {
      const effectiveStatus = getEffectiveStatus(job);
      if (filter === 'studying' && effectiveStatus !== 'Studying') return false;
      if (filter === 'needs_setup' && effectiveStatus !== 'Past Deadline - Needs Setup') return false;
      if (
        filter === 'pending' &&
        (effectiveStatus === 'Expired' ||
          effectiveStatus === 'Past Deadline - Needs Setup' ||
          (effectiveStatus !== 'Applied - Payment Pending' &&
            job.paymentStatus !== 'Pending'))
      ) {
        return false;
      }
      if (
        filter === 'ready' &&
        effectiveStatus !== 'Paid & Confirmed' &&
        effectiveStatus !== 'Admit Card Ready'
      ) {
        return false;
      }
      if (
        filter === 'done' &&
        effectiveStatus !== 'Exam Done' &&
        effectiveStatus !== 'Expired'
      ) {
        return false;
      }
      if (!q) return true;
      return [
        job.organization,
        job.postName,
        job.grade,
        job.circularRef,
        job.userId,
        job.paymentRef,
        job.qualifications,
        effectiveStatus,
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [jobs, search, filter]);

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleOpenEdit = (
    job: JobRecord,
    initialTab?: 'status' | 'details',
    focusPayment = false
  ) => {
    const locked = isLockedExpired(job);
    const parsedPay = parsePaymentMethodFromNotes(job.notes, job.userId, job.applicationFee);
    setEditTab(locked ? 'details' : initialTab || 'status');
    setEditingFeeDeadline(parsedPay.feeDeadline);
    setEditingPaymentSteps(
      parsedPay.rawInstructions ? formatPaymentInstructionForDisplay(parsedPay.rawInstructions) : ''
    );
    setShowPaymentEditor(
      focusPayment ||
        parsedPay.hasPaymentInfo ||
        getEffectiveStatus(job) === 'Applied - Payment Pending' ||
        getEffectiveStatus(job) === 'Past Deadline - Needs Setup'
    );
    setSaveTried(false);
    setEditingJob({ ...job });
  };

  const toDatetimeLocal = (val: string): string => {
    const parsed = parseScheduleDateTime(val);
    if (!parsed) return '';
    return `${parsed.date}T${parsed.time || '20:00'}`;
  };

  const fromDatetimeLocal = (val: string): string => {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(val.trim());
    return m ? `${m[1]} ${m[2]}` : val.trim();
  };

  const openPicker = (ref: React.RefObject<HTMLInputElement | null>) => {
    const el = ref.current;
    if (!el) return;
    if (typeof el.showPicker === 'function') {
      try {
        el.showPicker();
        return;
      } catch {
        // fallback to focus
      }
    }
    el.focus();
  };

  const editingOriginal = useMemo(() => {
    if (!editingJob) return null;
    return jobs.find((j) => j.id === editingJob.id && j.rowNumber === editingJob.rowNumber) || null;
  }, [editingJob, jobs]);

  const editingOriginalLocked = editingOriginal ? isLockedExpired(editingOriginal) : false;

  const rollbackImpact = useMemo(
    () =>
      editingJob && editingOriginal && !editingOriginalLocked
        ? analyzeStageRollback(editingOriginal, editingJob.status)
        : null,
    [editingJob, editingOriginal, editingOriginalLocked]
  );

  const editingDeadline = useMemo(
    () => (editingJob ? assessCircularDeadline(editingJob.endDate) : null),
    [editingJob?.endDate]
  );

  const editCheck = useMemo(
    () =>
      editingJob && !editingOriginalLocked
        ? validateJobCrossCheck(editingJob, jobs, { previous: editingOriginal })
        : { errors: [], warnings: [] },
    [editingJob, editingOriginalLocked, jobs, editingOriginal]
  );

  const handleStatusChange = (nextStatus: ApplicationStatus) => {
    if (editingOriginalLocked) return;
    setEditingJob((prev) => {
      if (!prev) return null;
      let nextPayment: PaymentStatus = prev.paymentStatus;
      if (
        nextStatus === 'Studying' ||
        nextStatus === 'Past Deadline - Needs Setup' ||
        nextStatus === 'Expired'
      ) {
        nextPayment = 'Unpaid';
      } else if (nextStatus === 'Applied - Payment Pending' && prev.paymentStatus === 'Unpaid') {
        nextPayment = 'Pending';
      } else if (
        (nextStatus === 'Paid & Confirmed' || nextStatus === 'Admit Card Ready') &&
        prev.paymentStatus !== 'Paid'
      ) {
        nextPayment = 'Paid';
      }
      return {
        ...prev,
        status: nextStatus,
        paymentStatus: nextPayment,
      };
    });
  };

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingJob) return;
    const postNameTrimmed = editingJob.postName.trim();
    if (!postNameTrimmed) {
      setEditTab('details');
      notify('warning', 'Post name is required', 'Enter the Job Post Name in the Job Details tab.');
      return;
    }

    const locked = editingOriginal ? isLockedExpired(editingOriginal) : false;
    if (!locked && editCheck.errors.length > 0) {
      setSaveTried(true);
      setEditTab('status');
      notify('error', 'Cannot save stage update', editCheck.errors[0]);
      return;
    }

    const hasRealPwd = Boolean(normalizePasswordValue(editingJob.password));
    const autoPromotePaid =
      !locked && editingJob.status === 'Past Deadline - Needs Setup' && hasRealPwd;
    const finalStatus: ApplicationStatus =
      locked && editingOriginal
        ? editingOriginal.status
        : autoPromotePaid
          ? 'Paid & Confirmed'
          : editingJob.status;
    const finalPayment: PaymentStatus =
      locked && editingOriginal
        ? editingOriginal.paymentStatus
        : autoPromotePaid
          ? 'Paid'
          : editingJob.paymentStatus;

    const nowIso = new Date().toISOString();

    if (autoPromotePaid) {
      notify(
        'success',
        'Marked Paid & Confirmed',
        'Password saved — this application moved out of Needs Setup to Paid & Confirmed.'
      );
    }

    onRequestUpdate({
      ...editingJob,
      postName: postNameTrimmed,
      organization: editingJob.organization.trim(),
      circularRef: editingJob.circularRef.trim(),
      grade: editingJob.grade.trim(),
      salary: editingJob.salary.trim(),
      vacancies: editingJob.vacancies.trim(),
      startDate: editingJob.startDate.trim(),
      endDate: editingJob.endDate.trim(),
      applicationFee: editingJob.applicationFee.trim(),
      ageLimit: editingJob.ageLimit.trim(),
      applyUrl: editingJob.applyUrl.trim(),
      qualifications: editingJob.qualifications.trim(),
      notes: upsertPaymentMethodInNotes(
        editingJob.notes.trim(),
        editingFeeDeadline,
        editingPaymentSteps
      ),
      // Keep status/payment/credentials untouched when editing details of a locked expired row
      status: finalStatus,
      paymentStatus: finalPayment,
      paymentRef: locked && editingOriginal ? editingOriginal.paymentRef : editingJob.paymentRef.trim(),
      userId: locked && editingOriginal ? editingOriginal.userId : editingJob.userId.trim(),
      password: locked && editingOriginal ? editingOriginal.password : editingJob.password.trim(),
      appliedAt: locked && editingOriginal
        ? editingOriginal.appliedAt
        : editingJob.appliedAt.trim(),
      updatedAt: nowIso,
    });
    setEditingJob(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <span className="hidden h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-600 to-indigo-500 text-white shadow-lg shadow-teal-500/30 sm:flex">
            <ListChecks className="h-6 w-6" />
          </span>
          <div>
          <h2 className="text-2xl font-extrabold tracking-tight text-slate-900">
            Applications ledger
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Live rows from your connected Google Sheet, with 72-hour unpaid
            payment countdowns and stored admit-card credentials.
          </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {jobs.length > 0 && (
            <button
              type="button"
              onClick={() => onOpenUploadCopy(null)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-4 py-2.5 text-xs font-semibold text-white whitespace-nowrap"
            >
              <FileUp className="h-3.5 w-3.5" />
              Upload Applicant Copy
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 shadow-sm hover:border-teal-300 hover:text-teal-800 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Sync sheet
          </button>
        </div>
      </div>

      {/* Urgent 72h payment & deadline alert banner */}
      {urgentAlerts.length > 0 && (
        <div
          role="alert"
          className={`overflow-hidden rounded-xl border shadow-sm ${
            urgentAlerts.some((a) => a.severity === 'critical')
              ? 'border-red-200 bg-gradient-to-r from-red-50 to-white'
              : 'border-amber-200 bg-gradient-to-r from-amber-50 to-white'
          }`}
        >
          <div className="flex items-center gap-3 border-b border-black/5 px-4 py-3">
            <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-red-600 text-white">
              <span className="absolute inset-0 animate-ping rounded-full bg-red-500/40" />
              <AlertTriangle className="relative h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900">
                {urgentAlerts.length} urgent reminder{urgentAlerts.length === 1 ? '' : 's'}
              </p>
              <p className="text-xs text-slate-600">
                Complete payment within 72 hours of applying to prevent cancellation
              </p>
            </div>
          </div>
          <ul className="divide-y divide-black/5">
            {urgentAlerts.slice(0, 4).map((alert) => (
              <li
                key={`${alert.jobId}-${alert.kind}`}
                className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-l-4 px-4 py-3 ${
                  alert.severity === 'critical' ? 'border-l-red-500' : 'border-l-amber-400'
                }`}
              >
                <div className="min-w-0 flex-1 basis-56">
                  <p className="truncate text-sm font-semibold text-slate-900">{alert.postName}</p>
                  <p className="truncate text-xs text-slate-500">
                    {alert.organization || 'Saved application'}
                  </p>
                </div>
                {alert.payment ? (
                  <PaymentCountdown info={alert.payment} />
                ) : (
                  <ClosingCountdown
                    endDate={alert.endDate}
                    fallbackMessage={alert.message}
                    severity={alert.severity}
                  />
                )}
                <button
                  type="button"
                  onClick={() => {
                    const target = jobs.find((j) => j.id === alert.jobId);
                    if (target) handleOpenEdit(target);
                  }}
                  className="shrink-0 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-teal-700"
                >
                  Update now
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Clean hairline summary strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(
          [
            ['Tracked applications', stats.total, ListChecks, 'from-slate-700 to-slate-500'],
            ['Deadlines within 5 days', stats.dueSoon, CalendarDays, 'from-amber-500 to-orange-500'],
            ['Payment pending (72h)', stats.paymentPending, Clock, 'from-red-500 to-rose-500'],
            ['Admit keys stored', stats.keysStored, KeyRound, 'from-teal-500 to-emerald-500'],
          ] as const
        ).map(([label, value, Icon, chip]) => (
          <div
            key={label}
            className="relative flex items-center gap-3.5 overflow-hidden rounded-2xl border border-slate-200/80 bg-white px-4 py-4"
          >
            <div className={`pointer-events-none absolute -right-6 -top-6 h-20 w-20 rounded-full bg-gradient-to-br ${chip} opacity-10`} />
            <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${chip} text-white shadow-md`}>
              <Icon className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="font-display text-2xl font-extrabold leading-none text-slate-900 font-tabular">{value}</p>
              <p className="mt-1 truncate text-xs font-medium text-slate-500">{label}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Search and segmented status filter */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search post, org, grade, or ID..."
            className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 shadow-sm focus:border-teal-600 focus:outline-none focus:ring-4 focus:ring-teal-600/10"
          />
        </div>

        <div className="flex items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/80 bg-white/70 p-1 shadow-sm backdrop-blur">
          {(
            [
              ['all', 'All'],
              ['studying', 'Studying'],
              ['needs_setup', 'Needs Setup'],
              ['pending', 'Payment Pending'],
              ['ready', 'Paid & Admit'],
              ['done', 'Expired / Done'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                filter === key
                  ? 'bg-slate-900 text-white shadow-md'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span>{label}</span>
              {key === 'needs_setup' && stats.needsSetup > 0 && (
                <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-600 px-1 font-mono text-[10px] font-semibold text-white">
                  {stats.needsSetup}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {filter === 'needs_setup' && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-900">
          <strong className="font-semibold">Past deadline (72h+ since close) — Needs Setup:</strong>{' '}
          These jobs are kept outside Studying and the 72h unpaid alert queue while you finish recording your{' '}
          <strong>Unpaid Applicant Copy</strong>, <strong>User ID</strong>, and <strong>Password</strong>. Entering a real{' '}
          <strong>Password / Key</strong> automatically marks the job as <strong>Paid &amp; Confirmed</strong>.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-4">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="h-12 animate-pulse rounded bg-slate-100" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white px-6 py-12 text-center">
          <p className="text-sm font-medium text-slate-900">
            {jobs.length === 0
              ? 'No job applications in this Google Sheet yet.'
              : 'No applications match your current filter.'}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {jobs.length === 0
              ? 'Extract your first circular PDF or link to populate your vault.'
              : 'Try clearing the search query or switching status tabs.'}
          </p>
          {jobs.length === 0 && (
            <button
              type="button"
              onClick={onOpenExtract}
              className="mt-5 rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 whitespace-nowrap"
            >
              Extract first circular
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {/* Compact Studying-stage deadline color key */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600">
            <span className="font-medium text-slate-700">Studying deadline alerts:</span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-red-600" />
              ≤1d Critical
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-500" />
              2–3d Urgent
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-yellow-500" />
              4–7d Soon
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              8+d Open
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3 w-3 text-red-600" />
              Expired (locked)
            </span>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full min-w-[1240px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-gradient-to-r from-slate-50 via-teal-50/40 to-indigo-50/40 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="w-[34%] min-w-[320px] px-4 py-3">Post &amp; Organization</th>
                  <th className="px-4 py-3">Grade / Salary</th>
                  <th className="px-4 py-3">Window</th>
                  <th className="px-4 py-3">Applied Time</th>
                  <th className="px-4 py-3">Status &amp; Payment</th>
                  <th className="px-4 py-3">Admit Credentials</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filtered.map((job) => {
                  const effectiveStatus = getEffectiveStatus(job);
                  const lockedExpired = isLockedExpired(job);
                  const isStudying = effectiveStatus === 'Studying';
                  const studyingStyle = isStudying
                    ? getStudyingUrgencyStyle(job.endDate)
                    : null;
                  const deadline = getDeadlineInfo(job.endDate);
                  const payWin = getPaymentWindowInfo(job);
                  const revealed = Boolean(revealedIds[job.id]);
                  const safeApplyUrl = isSafeHttpUrl(job.applyUrl) ? job.applyUrl : null;
                  const driveLinks = parseDriveLinksFromNotes(job.notes);

                  const rowBgClass = lockedExpired
                    ? 'bg-red-50/40 text-slate-600'
                    : studyingStyle
                      ? studyingStyle.rowClass
                      : 'hover:bg-slate-50/70';
                  const accentClass = lockedExpired
                    ? 'border-l-red-300'
                    : payWin?.overdue || payWin?.critical
                      ? 'border-l-red-500'
                      : payWin
                        ? 'border-l-amber-400'
                        : effectiveStatus === 'Paid & Confirmed' || effectiveStatus === 'Admit Card Ready'
                          ? 'border-l-emerald-500'
                          : effectiveStatus === 'Past Deadline - Needs Setup'
                            ? 'border-l-rose-400'
                            : studyingStyle
                              ? 'border-l-sky-400'
                              : 'border-l-transparent';

                  return (
                    <tr
                      key={`${job.id}-${job.rowNumber}`}
                      className={`group align-top border-l-4 transition-colors ${accentClass} ${rowBgClass}`}
                    >
                      <td className="min-w-[320px] max-w-[460px] px-4 py-4">
                        <p
                          title={`${job.postName} — click to preview`}
                          onClick={() => setPreviewJob(job)}
                          className={`cursor-pointer line-clamp-3 text-[15px] font-bold leading-snug transition-colors hover:text-teal-700 ${
                            lockedExpired ? 'text-slate-600' : 'text-slate-900'
                          }`}
                        >
                          {job.postName || 'Untitled post'}
                        </p>
                        <p className="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-slate-600">
                          <Building2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-600" />
                          <span className="line-clamp-2">{job.organization || 'Organization not set'}</span>
                        </p>
                        {(job.qualifications || job.applicationFee) && (
                          <p className="mt-2 line-clamp-2 rounded-lg border-l-2 border-teal-300 bg-slate-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-500">
                            {job.qualifications}
                            {job.qualifications && job.applicationFee ? ' · ' : ''}
                            {job.applicationFee ? `Fee: ${job.applicationFee}` : ''}
                          </p>
                        )}
                        {driveLinks.length > 0 && (
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {driveLinks.map((lnk) => (
                              <a
                                key={lnk.url}
                                href={lnk.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-[10px] font-semibold text-teal-800 transition-all hover:-translate-y-0.5 hover:border-teal-400 hover:bg-teal-100 hover:shadow-sm"
                              >
                                <FolderOpen className="h-2.5 w-2.5" />
                                {lnk.label}
                              </a>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-4 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2 py-1 text-xs font-bold text-indigo-700 ring-1 ring-inset ring-indigo-100">
                          <GraduationCap className="h-3.5 w-3.5" />
                          {job.grade || '—'}
                        </span>
                        <p className="mt-2 inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-slate-700 font-tabular">
                          <Banknote className="h-3.5 w-3.5 text-emerald-600" />
                          {job.salary || '—'}
                        </p>
                      </td>

                      <td className="px-4 py-4 text-xs whitespace-nowrap">
                        {(() => {
                          const [sDate, sTime] = formatScheduleDisplay(job.startDate).split(' · ');
                          const [eDate, eTime] = formatScheduleDisplay(job.endDate).split(' · ');
                          return (
                            <div className="space-y-1.5 font-tabular">
                              <div className="flex items-baseline gap-2">
                                <span className="w-11 text-[10px] font-bold uppercase tracking-wider text-slate-400">Opens</span>
                                <span className="font-mono font-semibold text-slate-600">{sDate || '—'}</span>
                                {sTime && <span className="font-mono text-slate-400">{sTime}</span>}
                              </div>
                              <div className="flex items-baseline gap-2">
                                <span className="w-11 text-[10px] font-bold uppercase tracking-wider text-slate-400">Closes</span>
                                <span className="font-mono font-bold text-slate-900">{eDate || '—'}</span>
                                {eTime && <span className="font-mono font-semibold text-slate-600">{eTime}</span>}
                              </div>
                            </div>
                          );
                        })()}
                        {studyingStyle ? (
                          <p
                            className={`mt-2 inline-flex items-center gap-1.5 rounded-full bg-white/80 px-2.5 py-1 text-[11px] font-semibold shadow-sm ring-1 ring-inset ring-slate-200 ${studyingStyle.textClass}`}
                          >
                            <span className={`h-2 w-2 shrink-0 rounded-full ${studyingStyle.dotClass}`} />
                            {studyingStyle.label}
                          </p>
                        ) : (
                          deadline && (
                            <p
                              className={`mt-2 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${
                                deadline.expired
                                  ? 'bg-red-50 text-red-700 ring-red-200'
                                  : deadline.urgent
                                    ? 'bg-amber-50 text-amber-800 ring-amber-200'
                                    : 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                              }`}
                            >
                              <Clock className="h-3 w-3" />
                              {deadline.label}
                            </p>
                          )
                        )}
                      </td>

                      <td className="px-4 py-4 text-xs whitespace-nowrap">
                        {(() => {
                          const appliedMs = parseAppliedTimestampMs(job.appliedAt);
                          if (appliedMs === null) {
                            return <span className="text-slate-300">{job.appliedAt.trim() || '—'}</span>;
                          }
                          const [aDate, aTime] = new Date(appliedMs).toLocaleString('en-GB', BST_STAMP_FORMAT).split(', ');
                          return (
                            <>
                              <p className="font-mono font-bold text-slate-800 font-tabular">{aDate}</p>
                              <p className="font-mono text-slate-500 font-tabular">{aTime} BST</p>
                              <p className="mt-2 inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
                                <Clock className="h-3 w-3" />
                                Pay by {new Date(appliedMs + 72 * 60 * 60 * 1000).toLocaleString('en-GB', BST_STAMP_FORMAT)}
                              </p>
                            </>
                          );
                        })()}
                      </td>

                      <td className="px-4 py-4 text-xs whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${statusPill(effectiveStatus).pill}`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${statusPill(effectiveStatus).dot}`} />
                          {effectiveStatus}
                        </span>
                        {lockedExpired ? (
                          <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-red-700/90">
                            <Lock className="h-3 w-3" />
                            Deadline passed · Locked
                          </p>
                        ) : effectiveStatus === 'Past Deadline - Needs Setup' ? (
                          (() => {
                            const hasUnpaidCopy = driveLinks.some((l) =>
                              /unpaid|applicant copy/i.test(l.label)
                            );
                            const hasUid = Boolean(job.userId.trim());
                            const hasPass = Boolean(normalizePasswordValue(job.password));
                            const missing: string[] = [];
                            if (!hasUnpaidCopy) missing.push('Copy');
                            if (!hasUid) missing.push('ID');
                            if (!hasPass) missing.push('Pass');
                            return (
                              <p className="mt-0.5 text-[11px] text-rose-700">
                                {missing.length > 0
                                  ? `Missing: ${missing.join(' · ')}`
                                  : 'Ready — set Pass to mark Paid'}
                              </p>
                            );
                          })()
                        ) : isStudying ? (
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            Not applied yet
                          </p>
                        ) : (
                          <p className="mt-0.5 text-slate-500">
                            Payment: {job.paymentStatus}
                            {job.paymentRef ? ` · ${job.paymentRef}` : ''}
                          </p>
                        )}
                        {payWin ? (
                          <div className="mt-2">
                            <PaymentCountdown info={payWin} />
                            {payWin.overdue && (
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(job, 'status')}
                                className="mt-1.5 inline-flex items-center rounded-md border border-teal-200 bg-teal-50 px-2 py-1 text-[11px] font-semibold text-teal-800 transition-colors hover:bg-teal-100"
                              >
                                Paid? Add password
                              </button>
                            )}
                          </div>
                        ) : effectiveStatus === 'Applied - Payment Pending' ? (
                          <p className="mt-2 rounded-md border border-dashed border-amber-300 bg-amber-50/60 px-2 py-1 text-[11px] text-amber-800">
                            Upload Unpaid PDF to confirm 72h timer
                          </p>
                        ) : null}
                      </td>

                      <td className="px-4 py-4 text-xs whitespace-nowrap">
                        {lockedExpired ? (
                          <span className="text-[11px] text-slate-400">
                            Unavailable (expired)
                          </span>
                        ) : isStudying ? (
                          <button
                            type="button"
                            onClick={() => handleOpenEdit(job)}
                            className="text-xs font-medium text-teal-700 hover:text-teal-900 hover:underline"
                          >
                            Mark as applied
                          </button>
                        ) : job.userId || job.password ? (
                          <div className="space-y-1 font-mono text-[11px]">
                            <div className="flex items-center gap-1.5 text-slate-800">
                              <span className="text-slate-400">ID:</span>
                              <span>{job.userId || '—'}</span>
                              {job.userId && (
                                <button
                                  type="button"
                                  onClick={() => copyValue(`${job.id}-uid`, job.userId)}
                                  className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                                  title="Copy User ID"
                                >
                                  {copiedKey === `${job.id}-uid` ? (
                                    <Check className="h-3 w-3 text-green-700" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                </button>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 text-slate-800">
                              <span className="text-slate-400">Key:</span>
                              <span>
                                {job.password
                                  ? revealed
                                    ? job.password
                                    : '••••••••'
                                  : '—'}
                              </span>
                              {job.password && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => toggleReveal(job.id)}
                                    className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                                    title={revealed ? 'Hide password' : 'Show password'}
                                  >
                                    {revealed ? (
                                      <EyeOff className="h-3 w-3" />
                                    ) : (
                                      <Eye className="h-3 w-3" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => copyValue(`${job.id}-pw`, job.password)}
                                    className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                                    title="Copy password"
                                  >
                                    {copiedKey === `${job.id}-pw` ? (
                                      <Check className="h-3 w-3 text-green-700" />
                                    ) : (
                                      <Copy className="h-3 w-3" />
                                    )}
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleOpenEdit(job)}
                            className="text-xs font-medium text-teal-700 hover:text-teal-900 hover:underline"
                          >
                            Add post-payment key
                          </button>
                        )}
                      </td>

                      <td className="px-4 py-4 align-top whitespace-nowrap">
                        <div className="ml-auto flex w-[156px] flex-col gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPreviewJob(job)}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 ring-1 ring-inset ring-indigo-100 transition-all hover:-translate-y-0.5 hover:bg-indigo-100 hover:shadow-sm"
                            title="Preview full details of this row"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Preview
                          </button>
                          {lockedExpired ? (
                            <button
                              type="button"
                              onClick={() => handleOpenEdit(job, 'details')}
                              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-all hover:-translate-y-0.5 hover:border-teal-300 hover:text-teal-800 hover:shadow-sm"
                              title="Fix job details (salary, grade, deadline). Status & payment remain locked while expired."
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Edit details
                            </button>
                          ) : (
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                onClick={() => onOpenUploadCopy(job)}
                                className="inline-flex items-center justify-center gap-1 rounded-xl bg-teal-50 px-2 py-2 text-xs font-semibold text-teal-800 ring-1 ring-inset ring-teal-100 transition-all hover:-translate-y-0.5 hover:bg-teal-100 hover:shadow-sm"
                                title="Upload Applicant Copy or Admit Card to Google Drive"
                              >
                                <FileUp className="h-3.5 w-3.5" />
                                PDF
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(job, 'status')}
                                className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs font-semibold text-slate-700 transition-all hover:-translate-y-0.5 hover:border-teal-300 hover:text-teal-800 hover:shadow-sm"
                                title="Edit job details (salary, grade, dates), status, payment, User ID & password"
                              >
                                <KeyRound className="h-3.5 w-3.5" />
                                Update
                              </button>
                            </div>
                          )}
                          <div className="flex items-center gap-1.5">
                            {safeApplyUrl ? (
                              <a
                                href={safeApplyUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                                title="Open application portal"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                Portal
                              </a>
                            ) : (
                              <span className="flex-1" />
                            )}
                            <button
                              type="button"
                              onClick={() => onRequestDelete(job)}
                              className="inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium text-slate-400 transition-colors hover:bg-red-50 hover:text-red-700"
                              title="Delete row from Google Sheet"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Full-details preview popup */}
      {previewJob && (() => {
        const pj = previewJob;
        const pjStatus = getEffectiveStatus(pj);
        const pjLinks = parseDriveLinksFromNotes(pj.notes);
        const pjDeadline = getDeadlineInfo(pj.endDate);
        const pjPayment = parsePaymentMethodFromNotes(pj.notes, pj.userId, pj.applicationFee);
        const pjPayWindow =
          pjStatus === 'Applied - Payment Pending' && hasConfirmedApplicationProof(pj)
            ? getPaymentWindowInfo(pj)
            : null;
        const appliedMs = parseAppliedTimestampMs(pj.appliedAt);
        const isPaid = pj.paymentStatus === 'Paid' || pjStatus === 'Paid & Confirmed' || pjStatus === 'Admit Card Ready';
        const isApplied = appliedMs !== null || isPaid || pjStatus === 'Applied - Payment Pending';
        const isPendingPay = !isPaid && (pjStatus === 'Applied - Payment Pending' || pj.paymentStatus === 'Pending');
        const [cDate, cTime] = formatScheduleDisplay(pj.endDate).split(' · ');
        const steps: Array<{ label: string; sub: string; done: boolean; bar: string }> = [
          {
            label: 'Applied',
            sub: appliedMs === null ? (isApplied ? 'Time not set' : 'Not yet') : `${new Date(appliedMs).toLocaleString('en-GB', BST_STAMP_FORMAT)}`,
            done: isApplied,
            bar: 'bg-teal-600',
          },
          {
            label: 'Payment',
            sub: isPaid ? 'Paid' : pj.paymentStatus || 'Unpaid',
            done: isPaid,
            bar: 'bg-emerald-500',
          },
          {
            label: pjDeadline?.expired ? 'Closed' : 'Closes',
            sub: `${cDate || '—'}${cTime ? `, ${cTime}` : ''}`,
            done: Boolean(pjDeadline?.expired),
            bar: 'bg-slate-500',
          },
          {
            label: 'Admit card',
            sub: pjStatus === 'Admit Card Ready' ? 'Ready' : 'Waiting',
            done: pjStatus === 'Admit Card Ready',
            bar: 'bg-indigo-500',
          },
        ];
        const infoRows: Array<[string, string]> = [
          ['Age limit', pj.ageLimit],
          ['Application fee', pj.applicationFee],
          ['Opens', formatScheduleDisplay(pj.startDate)],
          ['Closes', formatScheduleDisplay(pj.endDate)],
          ['Circular ref', pj.circularRef],
          ['Payment', `${pj.paymentStatus}${pj.paymentRef ? ` · ${pj.paymentRef}` : ''}`],
        ];
        return (
          <div
            className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            onClick={() => setPreviewJob(null)}
          >
            <div
              className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/25"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="relative border-b border-teal-100 bg-gradient-to-br from-teal-50 via-white to-indigo-50/60 px-6 pb-4 pt-5">
                <button
                  type="button"
                  onClick={() => setPreviewJob(null)}
                  className="absolute right-4 top-4 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white hover:text-slate-700 hover:shadow-sm"
                  aria-label="Close preview"
                >
                  <X className="h-4 w-4" />
                </button>
                <div className="flex flex-wrap items-center gap-2 pr-10">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${statusPill(pjStatus).pill}`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${statusPill(pjStatus).dot}`} />
                    {pjStatus}
                  </span>
                  {pjDeadline && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${
                        pjDeadline.expired
                          ? 'bg-red-50 text-red-700 ring-red-200'
                          : pjDeadline.urgent
                            ? 'bg-amber-50 text-amber-800 ring-amber-200'
                            : 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                      }`}
                    >
                      <Clock className="h-3 w-3" />
                      {pjDeadline.label}
                    </span>
                  )}
                </div>
                <h3 className="mt-2.5 text-2xl font-extrabold leading-snug text-slate-900">{pj.postName || 'Untitled post'}</h3>
                <p className="mt-1 flex items-start gap-1.5 text-sm text-slate-600">
                  <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-600" />
                  <span>
                    {pj.organization || 'Organization not set'}
                    {pj.circularRef ? ` · ${pj.circularRef}` : ''}
                  </span>
                </p>
              </div>

              <div className="grid shrink-0 grid-cols-2 gap-x-3 gap-y-3 border-b border-slate-200 px-6 py-4 sm:grid-cols-4">
                {steps.map((s) => (
                  <div key={s.label}>
                    <div className={`h-1.5 rounded-full ${s.done ? s.bar : 'bg-slate-200'}`} />
                    <p className={`mt-2 flex items-center gap-1 text-xs font-bold ${s.done ? 'text-slate-900' : 'text-slate-400'}`}>
                      {s.done ? <Check className="h-3 w-3 text-teal-600" /> : <span className="h-2 w-2 rounded-full border border-slate-300" />}
                      {s.label}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">{s.sub}</p>
                  </div>
                ))}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2 px-6 pt-4">
                {([
                  ['overview', 'Overview'],
                  ['eligibility', 'Eligibility'],
                  ['payment', 'Payment method'],
                  ['login', 'Login info'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPreviewTab(key)}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold transition-all ${
                      previewTab === key
                        ? 'bg-gradient-to-r from-teal-600 to-teal-500 text-white shadow-md shadow-teal-600/25'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80 hover:text-slate-900'
                    }`}
                  >
                    {label}
                    {key === 'payment' && isPendingPay && (
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          previewTab === 'payment' ? 'bg-amber-200' : 'bg-amber-500'
                        }`}
                        aria-hidden="true"
                      />
                    )}
                  </button>
                ))}
              </div>

              <div className="min-h-[220px] flex-1 overflow-y-auto px-6 py-4">
                {previewTab === 'overview' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      {([
                        ['Grade', pj.grade],
                        ['Salary', pj.salary],
                        ['Vacancies', pj.vacancies],
                      ] as const).map(([label, value]) => (
                        <div key={label} className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
                          <p className="mt-1 break-words text-lg font-extrabold text-slate-900">{value?.trim() || '—'}</p>
                        </div>
                      ))}
                    </div>
                    <dl className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white px-4 shadow-sm">
                      {infoRows.map(([label, value]) => (
                        <div key={label} className="flex flex-wrap items-baseline gap-x-3 py-2.5 text-sm">
                          <dt className="w-32 shrink-0 font-bold text-slate-800">{label}</dt>
                          <dd className="min-w-0 flex-1 break-words text-slate-600">
                            <span>{value?.trim() || '—'}</span>
                            {label === 'Payment' && (isPendingPay || pjPayment.hasPaymentInfo) && (
                              <button
                                type="button"
                                onClick={() => setPreviewTab('payment')}
                                className="ml-2.5 text-xs font-semibold text-teal-700 underline-offset-2 hover:text-teal-800 hover:underline"
                              >
                                View payment method
                              </button>
                            )}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}

                {previewTab === 'eligibility' && (
                  <p className="whitespace-pre-wrap rounded-2xl border border-slate-200 border-l-4 border-l-teal-400 bg-white px-5 py-4 text-sm leading-relaxed text-slate-700 shadow-sm">
                    {pj.qualifications?.trim() || 'No qualification details saved for this post.'}
                  </p>
                )}

                {previewTab === 'payment' && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900">
                            <Banknote className="h-4 w-4 text-teal-600" />
                            {pjPayment.detectedMethod || 'Payment Method'}
                          </span>
                          {pjPayment.detectedShortcode && (
                            <span className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-bold text-indigo-800">
                              SMS to {pjPayment.detectedShortcode}
                            </span>
                          )}
                          <span
                            className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                              isPaid
                                ? 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200'
                                : isPendingPay
                                  ? 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200'
                                  : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {isPaid ? 'Paid' : pj.paymentStatus || 'Unpaid'}
                          </span>
                        </div>
                        {pjPayment.feeDeadline && (
                          <p className="font-mono text-xs text-slate-600">
                            Pay within: <strong className="text-slate-900">{pjPayment.feeDeadline}</strong>
                          </p>
                        )}
                        {pj.applicationFee && (
                          <p className="text-xs text-slate-500">Fee: {pj.applicationFee}</p>
                        )}
                      </div>
                      {pjPayWindow && <PaymentCountdown info={pjPayWindow} />}
                    </div>

                    {pjPayment.hasPaymentInfo ? (
                      <>
                        {pjPayment.intro && (
                          <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs leading-relaxed text-amber-950">
                            {pjPayment.intro}
                          </div>
                        )}

                        {pjPayment.smsSteps.length > 0 && (
                          <div className="space-y-2.5">
                            {pjPayment.smsSteps.map((step, idx) => (
                              <div
                                key={`${step.label}-${idx}`}
                                className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span className="inline-flex h-6 items-center rounded-md bg-teal-700 px-2 text-[11px] font-bold text-white">
                                      {step.label}
                                    </span>
                                    {step.shortcode && (
                                      <span className="text-xs font-medium text-slate-500">
                                        Send to <strong className="font-mono text-slate-900">{step.shortcode}</strong>
                                      </span>
                                    )}
                                  </div>
                                  {step.copyText && (
                                    <button
                                      type="button"
                                      onClick={() => copyValue(`${pj.id}-sms-${idx}`, step.copyText)}
                                      className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-800 transition-colors hover:bg-teal-100"
                                    >
                                      {copiedKey === `${pj.id}-sms-${idx}` ? (
                                        <>
                                          <Check className="h-3.5 w-3.5 text-emerald-700" />
                                          Copied
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="h-3.5 w-3.5" />
                                          Copy SMS
                                        </>
                                      )}
                                    </button>
                                  )}
                                </div>

                                <p className="mt-2.5 text-xs text-slate-600">
                                  <span className="font-semibold text-slate-800">Format:</span>{' '}
                                  <span className="font-mono text-slate-900">{step.format}</span>
                                </p>

                                {step.copyText && (
                                  <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm font-bold text-slate-900">
                                    {step.copyText}
                                  </div>
                                )}

                                {step.reply && (
                                  <p className="mt-2 text-xs text-slate-500">
                                    <span className="font-semibold text-slate-700">Reply:</span> {step.reply}
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        )}

                        {pjPayment.rawInstructions && (
                          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
                            <div className="mb-2 flex items-center justify-between gap-2">
                              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                                Stored instructions
                              </span>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    copyValue(
                                      `${pj.id}-pay-all`,
                                      formatPaymentInstructionForDisplay(pjPayment.rawInstructions)
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                                >
                                  {copiedKey === `${pj.id}-pay-all` ? (
                                    <Check className="h-3 w-3 text-emerald-700" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  {copiedKey === `${pj.id}-pay-all` ? 'Copied' : 'Copy all'}
                                </button>
                                {!isLockedExpired(pj) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPreviewJob(null);
                                      handleOpenEdit(pj, 'status', true);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-white px-2 py-1 text-[11px] font-semibold text-teal-800 hover:bg-teal-50"
                                  >
                                    <Pencil className="h-3 w-3" />
                                    Edit steps
                                  </button>
                                )}
                              </div>
                            </div>
                            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-slate-700">
                              {formatPaymentInstructionForDisplay(pjPayment.rawInstructions)}
                            </pre>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 px-5 py-6 text-center">
                        <p className="text-sm font-semibold text-slate-800">
                          No payment steps saved yet
                        </p>
                        <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                          Upload the Unpaid Applicant Copy PDF to extract the fee deadline and Teletalk SMS instructions automatically, or paste them manually.
                        </p>
                        {!isLockedExpired(pj) && (
                          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setPreviewJob(null);
                                onOpenUploadCopy(pj);
                              }}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800"
                            >
                              <FileUp className="h-3.5 w-3.5" />
                              Upload Unpaid PDF
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setPreviewJob(null);
                                handleOpenEdit(pj, 'status', true);
                              }}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Add manually
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {previewTab === 'login' && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">User ID</p>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <p className="font-mono text-base font-bold text-slate-900">{pj.userId || '—'}</p>
                        {pj.userId && (
                          <button type="button" onClick={() => copyValue(`${pj.id}-uid`, pj.userId)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Copy User ID">
                            {copiedKey === `${pj.id}-uid` ? <Check className="h-4 w-4 text-green-700" /> : <Copy className="h-4 w-4" />}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Password / Key</p>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <p className="font-mono text-base font-bold text-slate-900">
                          {pj.password ? (revealedIds[pj.id] ? pj.password : '••••••••') : '—'}
                        </p>
                        {pj.password && (
                          <span className="flex items-center gap-0.5">
                            <button type="button" onClick={() => toggleReveal(pj.id)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Show / hide">
                              {revealedIds[pj.id] ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                            </button>
                            <button type="button" onClick={() => copyValue(`${pj.id}-pw`, pj.password)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Copy password">
                              {copiedKey === `${pj.id}-pw` ? <Check className="h-4 w-4 text-green-700" /> : <Copy className="h-4 w-4" />}
                            </button>
                          </span>
                        )}
                      </div>
                    </div>
                    {!pj.userId && !pj.password && (
                      <p className="text-xs text-slate-500 sm:col-span-2">No User ID or password saved yet — use Update after you apply / pay.</p>
                    )}
                  </div>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/70 px-6 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  {pjLinks.map((lnk) => (
                    <a
                      key={lnk.url}
                      href={lnk.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2 text-xs font-semibold text-teal-800 transition-all hover:-translate-y-0.5 hover:bg-teal-100"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      {lnk.label}
                    </a>
                  ))}
                  {isSafeHttpUrl(pj.applyUrl) && (
                    <a
                      href={pj.applyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 transition-all hover:-translate-y-0.5 hover:bg-indigo-100"
                    >
                      Application portal
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
                <div className="ml-auto flex items-center gap-3">
                  {pj.updatedAt && <span className="text-[11px] text-slate-500">Updated: {pj.updatedAt}</span>}
                  {!isLockedExpired(pj) && (
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewJob(null);
                        handleOpenEdit(pj, 'status');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-bold text-white"
                    >
                      Update
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Update Job Details, Status & Admit-Card Key Modal */}
      {editingJob && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveEdit}
            className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/20"
          >
            <div className="h-1 w-full shrink-0 bg-gradient-to-r from-teal-500 via-emerald-400 to-indigo-500" />
            {/* Header */}
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 bg-gradient-to-br from-teal-50/80 via-white to-indigo-50/60 px-6 py-4 shrink-0">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-600 to-indigo-500 text-white shadow-lg shadow-teal-600/30">
                  <Pencil className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <h3 className="truncate text-base font-bold text-slate-900">
                    {editingJob.postName || 'Edit application'}
                  </h3>
                  <p className="truncate text-xs text-slate-500">
                    {editingJob.organization || 'Update job details, payment status, and admit-card credentials'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingJob(null)}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white hover:text-slate-700 hover:shadow-sm"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Tabs */}
            <div className="flex items-center gap-1 border-b border-slate-200 bg-slate-50/70 px-6 py-2 shrink-0">
              <button
                type="button"
                onClick={() => setEditTab('status')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-all ${
                  editTab === 'status'
                    ? 'bg-gradient-to-r from-teal-600 to-teal-500 text-white shadow-md shadow-teal-600/25'
                    : 'text-slate-600 hover:bg-white hover:text-slate-900'
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" />
                Status &amp; Keys
                {editingOriginalLocked && <Lock className="h-3 w-3 text-red-600" />}
              </button>
              <button
                type="button"
                onClick={() => setEditTab('details')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-all ${
                  editTab === 'details'
                    ? 'bg-gradient-to-r from-teal-600 to-teal-500 text-white shadow-md shadow-teal-600/25'
                    : 'text-slate-600 hover:bg-white hover:text-slate-900'
                }`}
              >
                <Pencil className="h-3.5 w-3.5" />
                Job Details (Salary, Dates, Grade)
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto px-6 py-5">
              {editTab === 'status' ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {editingOriginalLocked ? (
                    <div className="sm:col-span-2 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3.5 py-3 text-xs leading-relaxed text-red-800">
                      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        This application expired before applying — status, payment,
                        and credentials are locked. If the deadline was extracted
                        incorrectly, switch to the <strong>Job Details</strong> tab
                        to fix it.
                      </span>
                    </div>
                  ) : (
                    <>
                      <label className="block sm:col-span-2">
                        <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                          Application Status
                        </span>
                        <select
                          value={editingJob.status}
                          onChange={(e) => handleStatusChange(e.target.value as ApplicationStatus)}
                          className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                        >
                          {APPLICATION_STATUSES.map((s) => {
                            const keptCurrent = editingOriginal?.status === s;
                            const disabled =
                              !keptCurrent &&
                              Boolean(
                                editingDeadline &&
                                  ((s === 'Studying' && editingDeadline.expired) ||
                                    (s === 'Applied - Payment Pending' && editingDeadline.over72h))
                              );
                            return (
                              <option key={s} value={s} disabled={disabled}>
                                {s}
                                {s === 'Studying' && disabled ? ' (deadline over)' : ''}
                                {s === 'Applied - Payment Pending' && disabled ? ' (72h+ since close)' : ''}
                              </option>
                            );
                          })}
                        </select>
                      </label>

                      {rollbackImpact && editingOriginal && (
                        <div
                          role="alert"
                          className="sm:col-span-2 space-y-2 rounded-lg border-2 border-red-300 bg-red-50 px-3.5 py-3 text-xs leading-relaxed text-red-950"
                        >
                          <div className="flex items-start gap-2">
                            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                            <div className="min-w-0 space-y-1">
                              <p className="font-bold text-red-900">
                                Backward Stage Rollback Detected ({rollbackImpact.fromStatus} → {rollbackImpact.toStatus})
                              </p>
                              <ul className="list-disc space-y-0.5 pl-4 text-red-900/95">
                                {rollbackImpact.consequences.map((c, idx) => (
                                  <li key={idx}>{c}</li>
                                ))}
                              </ul>
                              <p className="font-medium text-red-800">
                                Saving will open a 3-step Super-Admin confirmation before moving any Drive PDF to Trash.
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setEditingJob({
                                ...editingJob,
                                status: editingOriginal.status,
                                paymentStatus: editingOriginal.paymentStatus,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-900 hover:bg-red-100/70"
                          >
                            Cancel rollback — keep &ldquo;{editingOriginal.status}&rdquo;
                          </button>
                        </div>
                      )}

                      {editingJob.status === 'Studying' ? (
                        <div className="sm:col-span-2 rounded-md border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs leading-relaxed text-slate-600">
                          Payment status (Paid / Unpaid), 72-hour timer, User ID, and
                          admit-card password stay hidden while in the{' '}
                          <strong className="text-slate-800">Studying</strong> stage.
                          Change the status above to{' '}
                          <strong className="text-slate-800">
                            Applied - Payment Pending
                          </strong>{' '}
                          or <strong className="text-slate-800">Paid &amp; Confirmed</strong>{' '}
                          once you apply.
                        </div>
                      ) : editingJob.status === 'Expired' ? (
                        <div className="sm:col-span-2 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3.5 py-3 text-xs leading-relaxed text-red-800">
                          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            Marked as <strong>Expired</strong> — payment updates and
                            admit-card credentials are disabled for expired applications.
                          </span>
                        </div>
                      ) : (
                        <>
                          {editingJob.status === 'Past Deadline - Needs Setup' ? (
                            <div className="sm:col-span-2 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs leading-relaxed text-rose-900">
                              <strong className="font-semibold">Past deadline tracking setup:</strong>{' '}
                              Save your <strong>User ID</strong>, upload the <strong>Unpaid Applicant Copy</strong>, and enter your{' '}
                              <strong>Password / Key</strong> when you have it. Setting a real password automatically promotes this job to{' '}
                              <strong>Paid &amp; Confirmed</strong> (Paid).
                            </div>
                          ) : (
                            <label className="block sm:col-span-2">
                              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                                Payment Status
                              </span>
                              <select
                                value={editingJob.paymentStatus}
                                onChange={(e) =>
                                  setEditingJob({
                                    ...editingJob,
                                    paymentStatus: e.target.value as PaymentStatus,
                                  })
                                }
                                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                              >
                                {PAYMENT_STATUSES.map((s) => (
                                  <option key={s} value={s}>
                                    {s}
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}

                          <label className="block sm:col-span-2">
                            <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                              Applied Timestamp (= PDF &ldquo;pay within&rdquo; time minus 72h)
                            </span>
                            <input
                              type="text"
                              value={editingJob.appliedAt}
                              onChange={(e) =>
                                setEditingJob({ ...editingJob, appliedAt: e.target.value })
                              }
                              placeholder="e.g. 2026-12-23 15:09:48 (BST) or auto-filled from Unpaid PDF"
                              className={`w-full rounded-xl border-2 px-3 py-2 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 ${
                                saveTried &&
                                editingJob.status === 'Applied - Payment Pending' &&
                                editingJob.userId.trim() &&
                                !editingJob.appliedAt.trim()
                                  ? 'border-red-500 bg-red-50/40 focus:border-red-600 focus:ring-red-600/15'
                                  : 'border-slate-200 focus:border-teal-500 focus:ring-teal-500/20'
                              }`}
                            />
                            {editingJob.appliedAt.trim() ? (
                              (() => {
                                const ms = parseAppliedTimestampMs(editingJob.appliedAt);
                                if (ms === null) {
                                  return (
                                    <span className="mt-1 block text-[11px] text-red-700">
                                      Invalid date/time format — use YYYY-MM-DD HH:mm:ss (BST).
                                    </span>
                                  );
                                }
                                const bstStr = new Date(ms).toLocaleString('en-GB', {
                                  ...BST_STAMP_FORMAT,
                                  second: '2-digit',
                                });
                                if (ms - Date.now() > 5 * 60 * 1000) {
                                  return (
                                    <span className="mt-1 block text-[11px] text-red-700">
                                      {bstStr} BST is in the future — enter the actual apply time.
                                    </span>
                                  );
                                }
                                const overdueHours =
                                  Math.floor((Date.now() - ms) / (60 * 60 * 1000)) - 72;
                                if (editingJob.status === 'Applied - Payment Pending' && overdueHours >= 0) {
                                  return (
                                    <span className="mt-1 block text-[11px] font-medium text-red-700">
                                      Applied {bstStr} BST — payment time ended {overdueHours}h ago. Already paid? Switch status to Paid &amp; Confirmed and enter the Password / Key.
                                    </span>
                                  );
                                }
                                return (
                                  <span className="mt-1 block text-[11px] text-emerald-700">
                                    Parsed as {bstStr} BST — pay by{' '}
                                    {new Date(ms + 72 * 60 * 60 * 1000).toLocaleString('en-GB', BST_STAMP_FORMAT)} BST
                                    (this must match the &ldquo;pay within&rdquo; time on the PDF).
                                  </span>
                                );
                              })()
                            ) : editingJob.status === 'Applied - Payment Pending' &&
                              !hasConfirmedApplicationProof(editingJob) ? (
                              <span className="mt-1 block text-[11px] text-amber-700">
                                Upload the Unpaid PDF, or enter (&ldquo;pay within&rdquo; time on the PDF minus 72h), e.g. 2026-12-23 15:09:48.
                              </span>
                            ) : null}
                          </label>

                          <label className="block sm:col-span-2">
                            <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                              Payment Reference / Transaction ID
                            </span>
                            <input
                              type="text"
                              value={editingJob.paymentRef}
                              onChange={(e) =>
                                setEditingJob({ ...editingJob, paymentRef: e.target.value })
                              }
                              placeholder="e.g., TxID or Teletalk SMS confirmation"
                              className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                            />
                          </label>

                          <label className="block">
                            <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                              User ID (for admit card)
                            </span>
                            <input
                              type="text"
                              value={editingJob.userId}
                              onChange={(e) =>
                                setEditingJob({ ...editingJob, userId: e.target.value })
                              }
                              placeholder="Applicant User ID"
                              className={`w-full rounded-xl border-2 px-3 py-2 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 ${
                                saveTried &&
                                editingJob.status === 'Applied - Payment Pending' &&
                                editingJob.appliedAt.trim() &&
                                !editingJob.userId.trim()
                                  ? 'border-red-500 bg-red-50/40 focus:border-red-600 focus:ring-red-600/15'
                                  : 'border-slate-200 focus:border-teal-500 focus:ring-teal-500/20'
                              }`}
                            />
                          </label>

                          {(() => {
                            const isNeedsSetup = editingJob.status === 'Past Deadline - Needs Setup';
                            const paidStage = isPaidOrBeyondStage(
                              editingJob.status,
                              editingJob.paymentStatus
                            );
                            const normalizedPwd = normalizePasswordValue(editingJob.password);
                            const missingPwd = paidStage && !normalizedPwd;
                            const earlyPwd = !paidStage && !isNeedsSetup && Boolean(normalizedPwd);
                            const lockPwdInput =
                              !paidStage && !isNeedsSetup && !editingJob.password.trim();
                            return (
                              <label className="block">
                                <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                                  {isNeedsSetup
                                    ? 'Password / Key (marks Paid if set)'
                                    : paidStage
                                      ? 'Password / Key * (required for Paid)'
                                      : 'Password / Key (after payment only)'}
                                </span>
                                <input
                                  type="text"
                                  value={editingJob.password}
                                  disabled={lockPwdInput}
                                  required={paidStage}
                                  onChange={(e) =>
                                    setEditingJob({ ...editingJob, password: e.target.value })
                                  }
                                  placeholder={
                                    isNeedsSetup
                                      ? 'Enter password to mark Paid'
                                      : paidStage
                                        ? 'Enter post-payment password'
                                        : 'Issued only after payment'
                                  }
                                  className={`w-full rounded-xl border-2 px-3 py-2 font-mono text-xs focus:outline-none focus:ring-2 ${
                                    lockPwdInput
                                      ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
                                      : missingPwd || earlyPwd
                                        ? 'border-red-400 bg-red-50/40 text-slate-900 focus:border-red-600 focus:ring-red-600/15'
                                        : 'border-slate-200 bg-white text-slate-900 focus:border-teal-500 focus:ring-teal-500/20'
                                  }`}
                                />
                                {isNeedsSetup && normalizedPwd && (
                                  <span className="mt-1 block text-[11px] font-medium text-emerald-700">
                                    Will save as Paid &amp; Confirmed.
                                  </span>
                                )}
                                {isNeedsSetup && !normalizedPwd && (
                                  <span className="mt-1 block text-[11px] text-slate-500">
                                    Leave blank to stay in Needs Setup until you have the password.
                                  </span>
                                )}
                                {!isNeedsSetup && !paidStage && !earlyPwd && (
                                  <span className="mt-1 block text-[11px] text-slate-500">
                                    Unlocks once status/payment is Paid.
                                  </span>
                                )}
                                {missingPwd && (
                                  <span className="mt-1 block text-[11px] text-red-700">
                                    Required before moving to Paid / next steps.
                                  </span>
                                )}
                                {earlyPwd && (
                                  <span className="mt-1 block text-[11px] text-red-700">
                                    Clear password or mark status as Paid first.
                                  </span>
                                )}
                              </label>
                            );
                          })()}

                          {editCheck.errors.length > 0 && (
                            <div
                              role="alert"
                              className="sm:col-span-2 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs leading-relaxed text-red-900"
                            >
                              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-700" />
                              <div className="space-y-1">
                                {editCheck.errors.map((errMsg, i) => (
                                  <p key={i}>{errMsg}</p>
                                ))}
                              </div>
                            </div>
                          )}

                          {editCheck.errors.length === 0 && editCheck.warnings.length > 0 && (
                            <div className="sm:col-span-2 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-relaxed text-amber-950">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                              <div className="space-y-1">
                                {editCheck.warnings.map((warnMsg, i) => (
                                  <p key={i}>{warnMsg}</p>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </>
                  )}

                  <div className="sm:col-span-2 rounded-xl border border-amber-200 bg-amber-50/40 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-bold text-amber-950">
                        <Banknote className="h-3.5 w-3.5 text-amber-700" />
                        Payment Method &amp; SMS Steps
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowPaymentEditor((v) => !v)}
                        className="text-[11px] font-semibold text-teal-700 hover:text-teal-900"
                      >
                        {showPaymentEditor ? 'Hide' : 'Edit payment steps'}
                      </button>
                    </div>
                    {showPaymentEditor && (
                      <div className="mt-3 space-y-2.5">
                        <label className="block">
                          <span className="mb-1 block text-[11px] font-semibold text-slate-700">
                            Fee Payment Deadline (from PDF)
                          </span>
                          <input
                            type="text"
                            value={editingFeeDeadline}
                            onChange={(e) => setEditingFeeDeadline(e.target.value)}
                            placeholder="e.g., 2026-12-22 20:30:56"
                            className="w-full rounded-xl border border-amber-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                          />
                        </label>
                        <label className="block">
                          <span className="mb-1 block text-[11px] font-semibold text-slate-700">
                            Payment Instructions / SMS Format
                          </span>
                          <textarea
                            rows={4}
                            value={editingPaymentSteps}
                            onChange={(e) => setEditingPaymentSteps(e.target.value)}
                            placeholder={'Your User ID: HYUMZABR, pay within 2026-12-22 20:30:56 by Teletalk prepaid SMS.\n1st - SMS Format: ACC <space> <User ID> and send SMS to 16222\n[Example : ACC HYUMZABR]. 1st-SMS Reply: Returns a PIN (8 Digits)\n2nd - SMS Format: ACC <space> <YES> <space> <PIN> and send SMS to 16222'}
                            className="w-full rounded-xl border border-amber-200 bg-white px-3 py-2 font-mono text-[11px] leading-relaxed text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                          />
                          <span className="mt-1 block text-[11px] text-slate-500">
                            Paste directly from the unpaid copy — shown in the Payment method tab with copyable SMS steps.
                          </span>
                        </label>
                      </div>
                    )}
                  </div>

                  <label className="block sm:col-span-2">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Notes / Admit Card Hint
                    </span>
                    <textarea
                      rows={3}
                      value={editingJob.notes}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, notes: e.target.value })
                      }
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="block sm:col-span-2">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Job Post Name *
                    </span>
                    <input
                      type="text"
                      required
                      value={editingJob.postName}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, postName: e.target.value })
                      }
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Organization / Ministry
                    </span>
                    <input
                      type="text"
                      value={editingJob.organization}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, organization: e.target.value })
                      }
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Circular Reference
                    </span>
                    <input
                      type="text"
                      value={editingJob.circularRef}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, circularRef: e.target.value })
                      }
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Grade
                    </span>
                    <input
                      type="text"
                      value={editingJob.grade}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, grade: e.target.value })
                      }
                      placeholder="e.g., Grade-9"
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Salary Scale
                    </span>
                    <input
                      type="text"
                      value={editingJob.salary}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, salary: e.target.value })
                      }
                      placeholder="e.g., BDT 22,000 - 53,060"
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>

                  <div className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Application Start (Date &amp; Time · BST)
                    </span>
                    <div className="relative flex items-center">
                      <input
                        type="text"
                        value={editingJob.startDate}
                        onChange={(e) =>
                          setEditingJob({ ...editingJob, startDate: e.target.value })
                        }
                        placeholder="YYYY-MM-DD HH:mm"
                        className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 pr-9 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                      />
                      <input
                        ref={startPickerRef}
                        type="datetime-local"
                        value={toDatetimeLocal(editingJob.startDate)}
                        onChange={(e) => {
                          const next = fromDatetimeLocal(e.target.value);
                          if (next) setEditingJob({ ...editingJob, startDate: next });
                        }}
                        tabIndex={-1}
                        aria-hidden="true"
                        className="pointer-events-none absolute right-2 h-5 w-5 opacity-0"
                      />
                      <button
                        type="button"
                        onClick={() => openPicker(startPickerRef)}
                        title="Pick start date & time (BST)"
                        className="absolute right-2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-teal-700"
                      >
                        <Calendar className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {(() => {
                      const p = parseScheduleDateTime(editingJob.startDate);
                      return p && p.hasTime && p.time ? (
                        <p className="mt-1 text-[11px] text-slate-500">
                          {formatTime12h(p.time)} BST
                        </p>
                      ) : null;
                    })()}
                  </div>

                  <div className="block">
                    <span className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-700">
                      <span>Application Deadline (Date &amp; Time · BST)</span>
                      {editingDeadline?.expired && (
                        <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white">
                          {editingDeadline.over72h ? 'DATE & 72H OVER' : 'DEADLINE OVER'}
                        </span>
                      )}
                    </span>
                    <div className="relative flex items-center">
                      <input
                        type="text"
                        value={editingJob.endDate}
                        onChange={(e) =>
                          setEditingJob({ ...editingJob, endDate: e.target.value })
                        }
                        placeholder="YYYY-MM-DD HH:mm"
                        className={`w-full rounded-xl border-2 px-3 py-2 pr-9 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 ${
                          editingDeadline?.expired
                            ? 'border-red-500 bg-red-50/70 focus:border-red-600 focus:ring-red-600/15'
                            : 'border-slate-200 focus:border-teal-500 focus:ring-teal-500/20'
                        }`}
                      />
                      <input
                        ref={endPickerRef}
                        type="datetime-local"
                        value={toDatetimeLocal(editingJob.endDate)}
                        onChange={(e) => {
                          const next = fromDatetimeLocal(e.target.value);
                          if (next) setEditingJob({ ...editingJob, endDate: next });
                        }}
                        tabIndex={-1}
                        aria-hidden="true"
                        className="pointer-events-none absolute right-2 h-5 w-5 opacity-0"
                      />
                      <button
                        type="button"
                        onClick={() => openPicker(endPickerRef)}
                        title="Pick deadline date & time (BST)"
                        className="absolute right-2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-teal-700"
                      >
                        <Calendar className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {editingDeadline?.expired ? (
                      <p className="mt-1 text-[11px] font-medium text-red-700">
                        {editingDeadline.summary}
                      </p>
                    ) : (
                      (() => {
                        const p = parseScheduleDateTime(editingJob.endDate);
                        return p && p.hasTime && p.time ? (
                          <p className="mt-1 text-[11px] text-slate-500">
                            {formatTime12h(p.time)} BST
                          </p>
                        ) : null;
                      })()
                    )}
                  </div>

                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Vacancies
                    </span>
                    <input
                      type="text"
                      value={editingJob.vacancies}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, vacancies: e.target.value })
                      }
                      placeholder="e.g., 158"
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Application Fee
                    </span>
                    <input
                      type="text"
                      value={editingJob.applicationFee}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, applicationFee: e.target.value })
                      }
                      placeholder="e.g., BDT 200 + VAT/charge"
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Age Limit
                    </span>
                    <input
                      type="text"
                      value={editingJob.ageLimit}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, ageLimit: e.target.value })
                      }
                      placeholder="e.g., 18-32 years"
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Apply URL
                    </span>
                    <input
                      type="url"
                      value={editingJob.applyUrl}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, applyUrl: e.target.value })
                      }
                      placeholder="https://..."
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>

                  <label className="block sm:col-span-2">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Qualifications &amp; Requirements
                    </span>
                    <textarea
                      rows={3}
                      value={editingJob.qualifications}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, qualifications: e.target.value })
                      }
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 px-6 py-4 shrink-0">
              <button
                type="button"
                onClick={() => setEditingJob(null)}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className={`rounded-md px-4 py-2 text-sm font-medium text-white transition-colors ${
                  rollbackImpact
                    ? 'bg-red-700 hover:bg-red-800'
                    : 'bg-teal-700 hover:bg-teal-800'
                }`}
              >
                {rollbackImpact ? 'Open Rollback Check' : 'Review & save update'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
