import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileUp,
  FolderOpen,
  KeyRound,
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
import { notify } from '../lib/notify';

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

function statusTextColor(status: ApplicationStatus): string {
  switch (status) {
    case 'Paid & Confirmed':
    case 'Admit Card Ready':
      return 'text-green-700';
    case 'Applied - Payment Pending':
      return 'text-amber-700';
    case 'Past Deadline - Needs Setup':
      return 'text-rose-700';
    case 'Expired':
      return 'text-red-700';
    default:
      return 'text-slate-700';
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
  const [editTab, setEditTab] = useState<'status' | 'details'>('status');
  const startPickerRef = useRef<HTMLInputElement | null>(null);
  const endPickerRef = useRef<HTMLInputElement | null>(null);

  const urgentAlerts = useMemo(() => collectUrgentAlerts(jobs), [jobs]);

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

  const handleOpenEdit = (job: JobRecord, initialTab?: 'status' | 'details') => {
    const locked = isLockedExpired(job);
    setEditTab(locked ? 'details' : initialTab || 'status');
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
    const shouldStampApplied =
      !locked &&
      finalStatus === 'Paid & Confirmed' &&
      !editingJob.appliedAt.trim();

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
      notes: editingJob.notes.trim(),
      // Keep status/payment/credentials untouched when editing details of a locked expired row
      status: finalStatus,
      paymentStatus: finalPayment,
      paymentRef: locked && editingOriginal ? editingOriginal.paymentRef : editingJob.paymentRef.trim(),
      userId: locked && editingOriginal ? editingOriginal.userId : editingJob.userId.trim(),
      password: locked && editingOriginal ? editingOriginal.password : editingJob.password.trim(),
      appliedAt: locked && editingOriginal
        ? editingOriginal.appliedAt
        : shouldStampApplied
          ? nowIso
          : editingJob.appliedAt.trim(),
      updatedAt: nowIso,
    });
    setEditingJob(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-slate-900">
            Applications ledger
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Live rows from your connected Google Sheet, with 72-hour unpaid
            payment countdowns and stored admit-card credentials.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {jobs.length > 0 && (
            <button
              type="button"
              onClick={() => onOpenUploadCopy(null)}
              className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-teal-800 whitespace-nowrap"
            >
              <FileUp className="h-3.5 w-3.5" />
              Upload Applicant Copy
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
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
          className={`rounded-lg border px-4 py-3.5 ${
            urgentAlerts.some((a) => a.severity === 'critical')
              ? 'border-red-200 bg-red-50 text-red-900'
              : 'border-amber-200 bg-amber-50 text-amber-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-xs font-semibold">
                {urgentAlerts.length} urgent reminder
                {urgentAlerts.length === 1 ? '' : 's'} — complete payment
                within 72 hours of applying to prevent cancellation
              </p>
              <div className="flex flex-col gap-1 text-xs">
                {urgentAlerts.slice(0, 4).map((alert) => (
                  <div
                    key={`${alert.jobId}-${alert.kind}`}
                    className="flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="truncate">
                      <span className="font-medium">{alert.postName}</span>
                      {alert.organization ? ` (${alert.organization})` : ''} —{' '}
                      <span className="font-mono font-tabular">{alert.message}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const target = jobs.find((j) => j.id === alert.jobId);
                        if (target) handleOpenEdit(target);
                      }}
                      className="font-semibold underline underline-offset-2 whitespace-nowrap shrink-0"
                    >
                      Update now
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Clean hairline summary strip */}
      <div className="grid grid-cols-2 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Tracked applications</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-slate-900 font-tabular">
            {stats.total}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Deadlines within 5 days</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-amber-700 font-tabular">
            {stats.dueSoon}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Payment pending (72h)</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-red-700 font-tabular">
            {stats.paymentPending}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Admit keys stored</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-teal-800 font-tabular">
            {stats.keysStored}
          </p>
        </div>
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
            className="w-full rounded-md border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
          />
        </div>

        <div className="flex items-center gap-1 overflow-x-auto rounded-md bg-slate-100 p-1">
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
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                filter === key
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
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

          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full min-w-[960px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="px-4 py-3">Post &amp; Organization</th>
                  <th className="px-4 py-3">Grade / Salary</th>
                  <th className="px-4 py-3">Window</th>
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

                  return (
                    <tr
                      key={`${job.id}-${job.rowNumber}`}
                      className={`align-top transition-colors ${rowBgClass}`}
                    >
                      <td className="px-4 py-3.5 max-w-[260px]">
                        <p
                          className={`font-medium ${
                            lockedExpired ? 'text-slate-600' : 'text-slate-900'
                          }`}
                        >
                          {job.postName || 'Untitled post'}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {job.organization || 'Organization not set'}
                        </p>
                        {(job.qualifications || job.applicationFee) && (
                          <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-500">
                            {job.qualifications}
                            {job.qualifications && job.applicationFee ? ' · ' : ''}
                            {job.applicationFee ? `Fee: ${job.applicationFee}` : ''}
                          </p>
                        )}
                        {driveLinks.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            {driveLinks.map((lnk) => (
                              <a
                                key={lnk.url}
                                href={lnk.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white/90 px-1.5 py-0.5 text-[10px] font-medium text-teal-800 transition-colors hover:border-teal-300 hover:bg-teal-50"
                              >
                                <FolderOpen className="h-2.5 w-2.5" />
                                {lnk.label}
                              </a>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5 font-mono text-xs font-tabular text-slate-700 whitespace-nowrap">
                        <p className="font-medium text-slate-900">{job.grade || '—'}</p>
                        <p className="mt-0.5 text-slate-500">{job.salary || '—'}</p>
                      </td>

                      <td className="px-4 py-3.5 font-mono text-xs font-tabular whitespace-nowrap">
                        {(() => {
                          const startFmt = formatScheduleDisplay(job.startDate);
                          const endFmt = formatScheduleDisplay(job.endDate);
                          const hasAnyTime = startFmt.includes('·') || endFmt.includes('·');
                          if (hasAnyTime) {
                            return (
                              <div className="space-y-0.5 text-slate-600">
                                <p>{startFmt || '—'}</p>
                                <p className="text-slate-800">→ {endFmt || '—'}</p>
                              </div>
                            );
                          }
                          return (
                            <p className="text-slate-600">
                              {startFmt || '—'} → {endFmt || '—'}
                            </p>
                          );
                        })()}
                        {studyingStyle ? (
                          <p
                            className={`mt-1 inline-flex items-center gap-1.5 text-[11px] ${studyingStyle.textClass}`}
                          >
                            <span
                              className={`h-2 w-2 rounded-full shrink-0 ${studyingStyle.dotClass}`}
                            />
                            {studyingStyle.label}
                          </p>
                        ) : (
                          deadline && (
                            <p
                              className={`mt-0.5 text-[11px] font-medium ${
                                deadline.expired
                                  ? 'text-red-700'
                                  : deadline.urgent
                                    ? 'text-amber-700'
                                    : 'text-slate-500'
                              }`}
                            >
                              {deadline.label}
                            </p>
                          )
                        )}
                      </td>

                      <td className="px-4 py-3.5 text-xs whitespace-nowrap">
                        <p className={`font-semibold ${statusTextColor(effectiveStatus)}`}>
                          {effectiveStatus}
                        </p>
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
                          <p
                            className={`mt-1 inline-flex items-center gap-1 font-mono text-[11px] font-semibold font-tabular ${
                              payWin.critical ? 'text-red-700' : 'text-amber-700'
                            }`}
                          >
                            <Clock className="h-3 w-3" />
                            {payWin.label}
                          </p>
                        ) : effectiveStatus === 'Applied - Payment Pending' ? (
                          <p className="mt-1 text-[11px] text-amber-700">
                            Upload Unpaid PDF to confirm 72h timer
                          </p>
                        ) : null}
                      </td>

                      <td className="px-4 py-3.5 text-xs whitespace-nowrap">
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

                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {lockedExpired ? (
                            <button
                              type="button"
                              onClick={() => handleOpenEdit(job, 'details')}
                              className="inline-flex items-center gap-1 rounded px-2 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-white/80 hover:text-teal-800"
                              title="Fix job details (salary, grade, deadline). Status & payment remain locked while expired."
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Edit
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => onOpenUploadCopy(job)}
                                className="inline-flex items-center gap-1 rounded px-2 py-1.5 text-xs font-medium text-teal-800 transition-colors hover:bg-white/80 hover:text-teal-950"
                                title="Upload Applicant Copy or Admit Card to Google Drive"
                              >
                                <FileUp className="h-3.5 w-3.5" />
                                PDF
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(job, 'status')}
                                className="inline-flex items-center gap-1 rounded px-2 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-white/80 hover:text-teal-800"
                                title="Edit job details (salary, grade, dates), status, payment, User ID & password"
                              >
                                <KeyRound className="h-3.5 w-3.5" />
                                Update
                              </button>
                            </>
                          )}
                          {safeApplyUrl && (
                            <a
                              href={safeApplyUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="rounded p-1.5 text-slate-500 transition-colors hover:bg-white/80 hover:text-slate-900"
                              title="Open application portal"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => onRequestDelete(job)}
                            className="rounded p-1.5 text-slate-400 transition-colors hover:bg-red-100/70 hover:text-red-700"
                            title="Delete row from Google Sheet"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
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

      {/* Update Job Details, Status & Admit-Card Key Modal */}
      {editingJob && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveEdit}
            className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-lg border border-slate-200 bg-white shadow-xl"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4 shrink-0">
              <div className="min-w-0">
                <h3 className="truncate text-base font-semibold text-slate-900">
                  {editingJob.postName || 'Edit application'}
                </h3>
                <p className="truncate text-xs text-slate-500">
                  {editingJob.organization || 'Update job details, payment status, and admit-card credentials'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingJob(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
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
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  editTab === 'status'
                    ? 'bg-white text-teal-800 shadow-xs ring-1 ring-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" />
                Status &amp; Keys
                {editingOriginalLocked && <Lock className="h-3 w-3 text-red-600" />}
              </button>
              <button
                type="button"
                onClick={() => setEditTab('details')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  editTab === 'details'
                    ? 'bg-white text-teal-800 shadow-xs ring-1 ring-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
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
                        <span className="mb-1 block text-xs font-medium text-slate-700">
                          Application Status
                        </span>
                        <select
                          value={editingJob.status}
                          onChange={(e) => handleStatusChange(e.target.value as ApplicationStatus)}
                          className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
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
                              <span className="mb-1 block text-xs font-medium text-slate-700">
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
                                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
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
                            <span className="mb-1 block text-xs font-medium text-slate-700">
                              Applied Timestamp (from Unpaid PDF — starts 72h timer)
                            </span>
                            <input
                              type="text"
                              value={editingJob.appliedAt}
                              onChange={(e) =>
                                setEditingJob({ ...editingJob, appliedAt: e.target.value })
                              }
                              placeholder="e.g. 2026-12-26 15:22:30 (BST) or auto-filled from Unpaid PDF"
                              className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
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
                                  timeZone: 'Asia/Dhaka',
                                  day: '2-digit',
                                  month: 'short',
                                  year: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  second: '2-digit',
                                  hour12: true,
                                });
                                return (
                                  <span className="mt-1 block text-[11px] text-emerald-700">
                                    Parsed as {bstStr} BST — 72h timer runs from this time.
                                  </span>
                                );
                              })()
                            ) : editingJob.status === 'Applied - Payment Pending' &&
                              !hasConfirmedApplicationProof(editingJob) ? (
                              <span className="mt-1 block text-[11px] text-amber-700">
                                Paste the portal apply time (e.g. 2026-12-26 15:22:30) or upload the Unpaid PDF to start the 72h timer.
                              </span>
                            ) : null}
                          </label>

                          <label className="block sm:col-span-2">
                            <span className="mb-1 block text-xs font-medium text-slate-700">
                              Payment Reference / Transaction ID
                            </span>
                            <input
                              type="text"
                              value={editingJob.paymentRef}
                              onChange={(e) =>
                                setEditingJob({ ...editingJob, paymentRef: e.target.value })
                              }
                              placeholder="e.g., TxID or Teletalk SMS confirmation"
                              className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                            />
                          </label>

                          <label className="block">
                            <span className="mb-1 block text-xs font-medium text-slate-700">
                              User ID (for admit card)
                            </span>
                            <input
                              type="text"
                              value={editingJob.userId}
                              onChange={(e) =>
                                setEditingJob({ ...editingJob, userId: e.target.value })
                              }
                              placeholder="Applicant User ID"
                              className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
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
                                <span className="mb-1 block text-xs font-medium text-slate-700">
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
                                  className={`w-full rounded-md border px-3 py-2 font-mono text-xs focus:outline-none focus:ring-2 ${
                                    lockPwdInput
                                      ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
                                      : missingPwd || earlyPwd
                                        ? 'border-red-400 bg-red-50/40 text-slate-900 focus:border-red-600 focus:ring-red-600/15'
                                        : 'border-slate-300 bg-white text-slate-900 focus:border-teal-700 focus:ring-teal-700/15'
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

                  <label className="block sm:col-span-2">
                    <span className="mb-1 block text-xs font-medium text-slate-700">
                      Notes / Admit Card Hint
                    </span>
                    <textarea
                      rows={3}
                      value={editingJob.notes}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, notes: e.target.value })
                      }
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                    />
                  </label>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="block sm:col-span-2">
                    <span className="mb-1 block text-xs font-medium text-slate-700">
                      Job Post Name *
                    </span>
                    <input
                      type="text"
                      required
                      value={editingJob.postName}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, postName: e.target.value })
                      }
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-700">
                      Organization / Ministry
                    </span>
                    <input
                      type="text"
                      value={editingJob.organization}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, organization: e.target.value })
                      }
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-700">
                      Circular Reference
                    </span>
                    <input
                      type="text"
                      value={editingJob.circularRef}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, circularRef: e.target.value })
                      }
                      className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-700">
                      Grade
                    </span>
                    <input
                      type="text"
                      value={editingJob.grade}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, grade: e.target.value })
                      }
                      placeholder="e.g., Grade-9"
                      className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-700">
                      Salary Scale
                    </span>
                    <input
                      type="text"
                      value={editingJob.salary}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, salary: e.target.value })
                      }
                      placeholder="e.g., BDT 22,000 - 53,060"
                      className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                    />
                  </label>

                  <div className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-700">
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
                        className="w-full rounded-md border border-slate-300 px-3 py-2 pr-9 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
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
                        className={`w-full rounded-md border px-3 py-2 pr-9 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 ${
                          editingDeadline?.expired
                            ? 'border-red-500 bg-red-50/70 focus:border-red-600 focus:ring-red-600/15'
                            : 'border-slate-300 focus:border-teal-700 focus:ring-teal-700/15'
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
                    <span className="mb-1 block text-xs font-medium text-slate-700">
                      Vacancies
                    </span>
                    <input
                      type="text"
                      value={editingJob.vacancies}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, vacancies: e.target.value })
                      }
                      placeholder="e.g., 158"
                      className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-700">
                      Application Fee
                    </span>
                    <input
                      type="text"
                      value={editingJob.applicationFee}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, applicationFee: e.target.value })
                      }
                      placeholder="e.g., BDT 200 + VAT/charge"
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-700">
                      Age Limit
                    </span>
                    <input
                      type="text"
                      value={editingJob.ageLimit}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, ageLimit: e.target.value })
                      }
                      placeholder="e.g., 18-32 years"
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-700">
                      Apply URL
                    </span>
                    <input
                      type="url"
                      value={editingJob.applyUrl}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, applyUrl: e.target.value })
                      }
                      placeholder="https://..."
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                    />
                  </label>

                  <label className="block sm:col-span-2">
                    <span className="mb-1 block text-xs font-medium text-slate-700">
                      Qualifications &amp; Requirements
                    </span>
                    <textarea
                      rows={3}
                      value={editingJob.qualifications}
                      onChange={(e) =>
                        setEditingJob({ ...editingJob, qualifications: e.target.value })
                      }
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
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
