import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  Search,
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
  collectUrgentAlerts,
  getDeadlineInfo,
  getPaymentWindowInfo,
} from '../lib/deadlines';

interface ApplicationsLedgerProps {
  jobs: JobRecord[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onOpenExtract: () => void;
  onRequestUpdate: (updated: JobRecord) => void;
  onRequestDelete: (job: JobRecord) => void;
}

type FilterKey = 'all' | 'studying' | 'pending' | 'ready' | 'done';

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
  onRefresh,
  onOpenExtract,
  onRequestUpdate,
  onRequestDelete,
}: ApplicationsLedgerProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [editingJob, setEditingJob] = useState<JobRecord | null>(null);

  const urgentAlerts = useMemo(() => collectUrgentAlerts(jobs), [jobs]);

  const stats = useMemo(() => {
    const total = jobs.length;
    const paymentPending = jobs.filter(
      (j) => j.status === 'Applied - Payment Pending' || j.paymentStatus === 'Pending'
    ).length;
    const keysStored = jobs.filter((j) => j.userId.trim() || j.password.trim()).length;
    const dueSoon = jobs.filter((j) => {
      if (j.status === 'Exam Done' || j.status === 'Expired') return false;
      const d = getDeadlineInfo(j.endDate);
      return d && !d.expired && d.urgent;
    }).length;
    return { total, paymentPending, keysStored, dueSoon };
  }, [jobs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return jobs.filter((job) => {
      if (filter === 'studying' && job.status !== 'Studying') return false;
      if (
        filter === 'pending' &&
        job.status !== 'Applied - Payment Pending' &&
        job.paymentStatus !== 'Pending'
      ) {
        return false;
      }
      if (
        filter === 'ready' &&
        job.status !== 'Paid & Confirmed' &&
        job.status !== 'Admit Card Ready'
      ) {
        return false;
      }
      if (filter === 'done' && job.status !== 'Exam Done' && job.status !== 'Expired') {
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

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingJob) return;
    const nowIso = new Date().toISOString();
    const shouldStampApplied =
      (editingJob.status === 'Applied - Payment Pending' ||
        editingJob.status === 'Paid & Confirmed') &&
      !editingJob.appliedAt.trim();
    onRequestUpdate({
      ...editingJob,
      updatedAt: nowIso,
      appliedAt: shouldStampApplied ? nowIso : editingJob.appliedAt.trim(),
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
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Sync sheet
        </button>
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
                        if (target) setEditingJob(target);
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
              ['pending', 'Payment Pending'],
              ['ready', 'Paid & Admit'],
              ['done', 'Completed'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                filter === key
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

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
                const deadline = getDeadlineInfo(job.endDate);
                const payWin = getPaymentWindowInfo(job);
                const revealed = Boolean(revealedIds[job.id]);
                const safeApplyUrl = isSafeHttpUrl(job.applyUrl) ? job.applyUrl : null;
                return (
                  <tr
                    key={`${job.id}-${job.rowNumber}`}
                    className="align-top transition-colors hover:bg-slate-50/70"
                  >
                    <td className="px-4 py-3.5 max-w-[260px]">
                      <p className="font-medium text-slate-900">{job.postName || 'Untitled post'}</p>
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
                    </td>

                    <td className="px-4 py-3.5 font-mono text-xs font-tabular text-slate-700 whitespace-nowrap">
                      <p className="font-medium text-slate-900">{job.grade || '—'}</p>
                      <p className="mt-0.5 text-slate-500">{job.salary || '—'}</p>
                    </td>

                    <td className="px-4 py-3.5 font-mono text-xs font-tabular whitespace-nowrap">
                      <p className="text-slate-600">
                        {job.startDate || '—'} → {job.endDate || '—'}
                      </p>
                      {deadline && (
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
                      )}
                    </td>

                    <td className="px-4 py-3.5 text-xs whitespace-nowrap">
                      <p className={`font-semibold ${statusTextColor(job.status)}`}>
                        {job.status}
                      </p>
                      <p className="mt-0.5 text-slate-500">
                        Payment: {job.paymentStatus}
                        {job.paymentRef ? ` · ${job.paymentRef}` : ''}
                      </p>
                      {payWin && (
                        <p
                          className={`mt-1 inline-flex items-center gap-1 font-mono text-[11px] font-semibold font-tabular ${
                            payWin.critical ? 'text-red-700' : 'text-amber-700'
                          }`}
                        >
                          <Clock className="h-3 w-3" />
                          {payWin.label}
                        </p>
                      )}
                    </td>

                    <td className="px-4 py-3.5 text-xs whitespace-nowrap">
                      {job.userId || job.password ? (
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
                          onClick={() => setEditingJob(job)}
                          className="text-xs font-medium text-teal-700 hover:text-teal-900 hover:underline"
                        >
                          Add post-payment key
                        </button>
                      )}
                    </td>

                    <td className="px-4 py-3.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setEditingJob(job)}
                          className="inline-flex items-center gap-1 rounded px-2 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-teal-800"
                          title="Update status, payment, User ID & password"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          Update
                        </button>
                        {safeApplyUrl && (
                          <a
                            href={safeApplyUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rounded p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                            title="Open application portal"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => onRequestDelete(job)}
                          className="rounded p-1.5 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-700"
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
      )}

      {/* Update Status & Admit-Card Key Modal */}
      {editingJob && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-lg rounded-lg border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-3">
              <div className="min-w-0">
                <h3 className="truncate text-base font-semibold text-slate-900">
                  {editingJob.postName}
                </h3>
                <p className="truncate text-xs text-slate-500">
                  {editingJob.organization || 'Update payment status and admit-card credentials'}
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

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-700">
                  Application Status
                </span>
                <select
                  value={editingJob.status}
                  onChange={(e) =>
                    setEditingJob({
                      ...editingJob,
                      status: e.target.value as ApplicationStatus,
                    })
                  }
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                >
                  {APPLICATION_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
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

              <label className="block sm:col-span-2">
                <span className="mb-1 block text-xs font-medium text-slate-700">
                  Applied Timestamp (starts 72h payment alert timer)
                </span>
                <input
                  type="text"
                  value={editingJob.appliedAt}
                  onChange={(e) =>
                    setEditingJob({ ...editingJob, appliedAt: e.target.value })
                  }
                  placeholder="Leave blank to stamp current time when marking Applied"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                />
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

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-700">
                  Password / Key (for admit card)
                </span>
                <input
                  type="text"
                  value={editingJob.password}
                  onChange={(e) =>
                    setEditingJob({ ...editingJob, password: e.target.value })
                  }
                  placeholder="Portal password or key"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                />
              </label>

              <label className="block sm:col-span-2">
                <span className="mb-1 block text-xs font-medium text-slate-700">
                  Notes / Admit Card Hint
                </span>
                <textarea
                  rows={2}
                  value={editingJob.notes}
                  onChange={(e) =>
                    setEditingJob({ ...editingJob, notes: e.target.value })
                  }
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                />
              </label>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4">
              <button
                type="button"
                onClick={() => setEditingJob(null)}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
              >
                Review &amp; save update
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
