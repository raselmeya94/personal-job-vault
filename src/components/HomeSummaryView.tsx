import { useMemo } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileUp,
  ListChecks,
  UserRound,
} from 'lucide-react';
import type { AutofillProfile, JobRecord, SheetMetadata } from '../types';
import type { LedgerFilterKey } from './ApplicationsLedger';
import {
  collectUrgentAlerts,
  formatScheduleDisplay,
  getDeadlineInfo,
  getEffectiveStatus,
  getPaymentWindowInfo,
  getStudyingUrgencyStyle,
} from '../lib/deadlines';

interface HomeSummaryViewProps {
  user: User | null;
  sheetMeta: SheetMetadata;
  jobs: JobRecord[];
  profile: AutofillProfile;
  loading: boolean;
  onNavigate: (
    tab: 'ledger' | 'extract' | 'profile' | 'extension',
    ledgerFilter?: LedgerFilterKey
  ) => void;
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function getFirstName(user: User | null): string {
  const display = user?.displayName?.trim();
  if (display) {
    return display;
  }
  const email = user?.email?.trim();
  if (email) {
    const local = email.split('@')[0] || '';
    return local.replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return 'there';
}

function getFormattedToday(): string {
  return new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

export function HomeSummaryView({
  user,
  sheetMeta,
  jobs,
  profile,
  loading,
  onNavigate,
}: HomeSummaryViewProps) {
  const name = getFirstName(user);
  const greeting = getGreeting();
  const todayLabel = getFormattedToday();

  const summary = useMemo(() => {
    const total = jobs.length;
    const studying = jobs.filter((j) => getEffectiveStatus(j) === 'Studying').length;
    const needsSetup = jobs.filter(
      (j) => getEffectiveStatus(j) === 'Past Deadline - Needs Setup'
    ).length;
    const unpaid = jobs.filter((j) => {
      const eff = getEffectiveStatus(j);
      return (
        eff !== 'Expired' &&
        eff !== 'Past Deadline - Needs Setup' &&
        j.paymentStatus !== 'Paid' &&
        (eff === 'Applied - Payment Pending' || j.paymentStatus === 'Pending')
      );
    }).length;
    const paidOrAdmit = jobs.filter((j) => {
      const eff = getEffectiveStatus(j);
      return eff === 'Paid & Confirmed' || eff === 'Admit Card Ready';
    }).length;
    const completed = jobs.filter((j) => {
      const eff = getEffectiveStatus(j);
      return eff === 'Exam Done' || eff === 'Expired';
    }).length;
    const closingSoon = jobs.filter((j) => {
      const eff = getEffectiveStatus(j);
      if (eff === 'Exam Done' || eff === 'Expired' || eff === 'Past Deadline - Needs Setup') return false;
      const d = getDeadlineInfo(j.endDate);
      return d && !d.expired && d.daysLeft <= 7;
    }).length;
    const keysStored = jobs.filter(
      (j) => j.userId.trim() || j.password.trim()
    ).length;

    const urgent = collectUrgentAlerts(jobs);

    const recent = [...jobs]
      .sort((a, b) => {
        const ta = new Date(a.updatedAt || 0).getTime();
        const tb = new Date(b.updatedAt || 0).getTime();
        return tb - ta;
      })
      .slice(0, 5);

    return {
      total,
      studying,
      needsSetup,
      unpaid,
      paidOrAdmit,
      completed,
      closingSoon,
      keysStored,
      urgent,
      recent,
    };
  }, [jobs]);

  const profileStats = useMemo(() => {
    const values = Object.values(profile);
    const filled = values.filter((v) => v.trim().length > 0).length;
    const total = values.length;
    const pct = total ? Math.round((filled / total) * 100) : 0;
    return { filled, total, pct };
  }, [profile]);

  const statusLine =
    loading
      ? 'Syncing your latest applications from Google Sheets...'
      : summary.total === 0
        ? 'Your vault is ready. Start by extracting your first job circular PDF.'
        : summary.urgent.length > 0
          ? `You have ${summary.urgent.length} reminder${summary.urgent.length === 1 ? '' : 's'} to review before deadlines pass.`
          : 'Everything looks calm and organized. All payments and deadlines are on track.';

  const breakdownRows: Array<{
    label: string;
    count: number;
    barClass: string;
    filterKey: LedgerFilterKey;
  }> = [
    { label: 'Studying', count: summary.studying, barClass: 'bg-slate-500', filterKey: 'studying' },
    { label: 'Needs setup (past deadline)', count: summary.needsSetup, barClass: 'bg-rose-600', filterKey: 'needs_setup' },
    { label: 'Payment pending', count: summary.unpaid, barClass: 'bg-amber-600', filterKey: 'pending' },
    { label: 'Paid & admit ready', count: summary.paidOrAdmit, barClass: 'bg-teal-700', filterKey: 'ready' },
    { label: 'Expired / done', count: summary.completed, barClass: 'bg-slate-300', filterKey: 'done' },
  ];

  return (
    <div className="space-y-8">
      {/* Welcoming Hero Banner */}
      <section className="rounded-xl border border-slate-200 bg-white px-6 py-7 sm:px-8 sm:py-8">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="max-w-2xl">
            <p className="text-xs font-medium text-teal-800">{todayLabel}</p>
            <h1
              className="mt-2 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl"
              style={{ textWrap: 'balance' }}
            >
              {greeting}, {name}
            </h1>
            <p className="mt-2.5 text-[15px] leading-relaxed text-slate-600">
              {statusLine}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
              <span>Vault: {sheetMeta.title}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono font-tabular">
                Autofill {profileStats.filled}/{profileStats.total} ready
              </span>
              <span aria-hidden="true">·</span>
              <a
                href={sheetMeta.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-teal-800 hover:underline"
              >
                Open Google Sheet
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('extract')}
              className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-teal-700 to-teal-600 px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-all hover:from-teal-800 hover:to-teal-700 hover:shadow-sm whitespace-nowrap"
            >
              <FileUp className="h-4 w-4" />
              Add new circular
            </button>
            <button
              type="button"
              onClick={() => onNavigate('ledger', 'all')}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:border-slate-400 hover:bg-slate-50 whitespace-nowrap"
            >
              Open ledger
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </section>

      {/* Interactive 4-Metric Summary Strip */}
      <section className="grid grid-cols-2 divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        <button
          type="button"
          onClick={() => onNavigate('ledger', 'all')}
          className="group px-6 py-5 text-left transition-colors hover:bg-slate-50/90 focus:outline-none focus-visible:bg-teal-50/40"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-slate-500">Total applications</p>
            <ArrowUpRight className="h-3.5 w-3.5 text-slate-300 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-teal-700" />
          </div>
          <p className="mt-1.5 font-mono text-3xl font-semibold text-slate-900 font-tabular">
            {loading ? '—' : summary.total}
          </p>
          <p className="mt-1 text-xs text-slate-500">Saved in your sheet</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('ledger', 'pending')}
          className="group px-6 py-5 text-left transition-colors hover:bg-amber-50/40 focus:outline-none focus-visible:bg-amber-50/60"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-slate-500">Unpaid (72h window)</p>
            <ArrowUpRight className="h-3.5 w-3.5 text-slate-300 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-amber-700" />
          </div>
          <p
            className={`mt-1.5 font-mono text-3xl font-semibold font-tabular ${
              summary.unpaid > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {loading ? '—' : summary.unpaid}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {summary.unpaid > 0 ? 'Pay before cancellation' : 'No unpaid items'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('ledger', 'studying')}
          className="group px-6 py-5 text-left transition-colors hover:bg-teal-50/35 focus:outline-none focus-visible:bg-teal-50/50"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-slate-500">Closing this week</p>
            <ArrowUpRight className="h-3.5 w-3.5 text-slate-300 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-teal-700" />
          </div>
          <p className="mt-1.5 font-mono text-3xl font-semibold text-slate-900 font-tabular">
            {loading ? '—' : summary.closingSoon}
          </p>
          <p className="mt-1 text-xs text-slate-500">Within the next 7 days</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('ledger', 'ready')}
          className="group px-6 py-5 text-left transition-colors hover:bg-teal-50/35 focus:outline-none focus-visible:bg-teal-50/50"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-slate-500">Admit keys stored</p>
            <ArrowUpRight className="h-3.5 w-3.5 text-slate-300 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-teal-700" />
          </div>
          <p className="mt-1.5 font-mono text-3xl font-semibold text-teal-800 font-tabular">
            {loading ? '—' : summary.keysStored}
          </p>
          <p className="mt-1 text-xs text-slate-500">User ID &amp; password saved</p>
        </button>
      </section>

      {/* Middle 2-Column Summary: Reminders + Stage Breakdown */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7">
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              Reminders &amp; priorities
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('ledger')}
              className="text-xs font-medium text-teal-800 hover:underline whitespace-nowrap shrink-0"
            >
              Review in ledger
            </button>
          </div>

          {loading ? (
            <div className="mt-4 space-y-2.5">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-md bg-slate-100" />
              ))}
            </div>
          ) : summary.urgent.length === 0 ? (
            <div className="flex flex-col items-start gap-2 py-8">
              <CheckCircle2 className="h-6 w-6 text-teal-700" />
              <p className="text-sm font-semibold text-slate-900">
                All caught up
              </p>
              <p className="max-w-md text-xs leading-relaxed text-slate-500">
                {summary.total === 0
                  ? 'Add a job circular PDF or link to start tracking deadlines and 72-hour post-application payment reminders.'
                  : 'No unpaid 72-hour payment windows or applications closing in the next 3 days.'}
              </p>
            </div>
          ) : (
            <ul className="mt-2 divide-y divide-slate-200">
              {summary.urgent.slice(0, 5).map((item) => (
                <li key={`${item.jobId}-${item.kind}`}>
                  <button
                    type="button"
                    onClick={() =>
                      onNavigate(
                        'ledger',
                        item.kind === 'payment' ? 'pending' : 'studying'
                      )
                    }
                    className="group flex w-full flex-wrap items-center justify-between gap-3 rounded-lg px-2 py-3.5 text-left transition-colors hover:bg-slate-50"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900 group-hover:text-teal-800">
                        {item.postName}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-slate-500">
                        {item.organization || 'Saved application'}
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 font-mono text-xs font-semibold font-tabular whitespace-nowrap ${
                        item.severity === 'critical'
                          ? 'text-red-700'
                          : 'text-amber-700'
                      }`}
                    >
                      <Clock className="h-3.5 w-3.5" />
                      {item.message}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5">
          <div className="border-b border-slate-200 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              Application overview
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Click any stage to filter your ledger.
            </p>
          </div>

          <div className="mt-4 space-y-2">
            {breakdownRows.map((row) => {
              const pct =
                summary.total > 0
                  ? Math.round((row.count / summary.total) * 100)
                  : 0;
              return (
                <button
                  key={row.label}
                  type="button"
                  onClick={() => onNavigate('ledger', row.filterKey)}
                  className="group block w-full rounded-lg px-2 py-2 text-left transition-colors hover:bg-slate-50"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700 group-hover:text-teal-800">
                      {row.label}
                    </span>
                    <span className="font-mono text-slate-600 font-tabular">
                      {loading ? '—' : `${row.count} (${pct}%)`}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${row.barClass}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>

          <div className="mt-6 border-t border-slate-200 pt-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700">
                Autofill profile readiness
              </span>
              <span className="font-mono text-teal-800 font-tabular">
                {profileStats.pct}%
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {profileStats.filled} of {profileStats.total} fields ready for
              one-click form filling.
            </p>
          </div>
        </section>
      </div>

      {/* Recently Updated Snapshot (Read-only Summary) */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Recent activity
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Latest entries synced from your Google Sheet.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('ledger')}
            className="text-xs font-medium text-teal-800 hover:underline whitespace-nowrap shrink-0"
          >
            View full ledger
          </button>
        </div>

        {loading ? (
          <div className="mt-4 space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded bg-slate-100" />
            ))}
          </div>
        ) : summary.recent.length === 0 ? (
          <p className="py-6 text-sm text-slate-500">
            No applications recorded yet. Use <strong>Add new circular</strong>{' '}
            above to extract your first job notice.
          </p>
        ) : (
          <ul className="divide-y divide-slate-200">
            {summary.recent.map((job) => {
              const eff = getEffectiveStatus(job);
              const payWin = getPaymentWindowInfo(job);
              const studyingStyle =
                eff === 'Studying' ? getStudyingUrgencyStyle(job.endDate) : null;
              const targetFilter: LedgerFilterKey =
                eff === 'Studying'
                  ? 'studying'
                  : eff === 'Past Deadline - Needs Setup'
                    ? 'needs_setup'
                    : eff === 'Applied - Payment Pending'
                      ? 'pending'
                      : eff === 'Paid & Confirmed' || eff === 'Admit Card Ready'
                        ? 'ready'
                        : 'done';
              return (
                <li key={`${job.id}-${job.rowNumber}`}>
                  <button
                    type="button"
                    onClick={() => onNavigate('ledger', targetFilter)}
                    className="group flex w-full flex-col gap-2 rounded-lg px-2 py-3.5 text-left text-sm transition-colors hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                  >
                    <div className="min-w-0 flex-1">
                      <p
                        title={job.postName || 'Untitled post'}
                        className="line-clamp-2 break-words font-medium text-slate-900 group-hover:text-teal-800"
                      >
                        {job.postName || 'Untitled post'}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-slate-500">
                        {[job.organization, job.grade, job.salary]
                          .filter(Boolean)
                          .join(' · ') || 'Circular details saved'}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 text-xs whitespace-nowrap shrink-0">
                      <span
                        className={`inline-flex items-center gap-1.5 font-medium ${
                          payWin?.critical || eff === 'Expired'
                            ? 'text-red-700'
                            : eff === 'Past Deadline - Needs Setup'
                              ? 'text-rose-700'
                              : eff === 'Paid & Confirmed' ||
                                  eff === 'Admit Card Ready'
                                ? 'text-green-700'
                                : eff === 'Applied - Payment Pending'
                                  ? 'text-amber-700'
                                  : studyingStyle
                                    ? studyingStyle.textClass
                                    : 'text-slate-600'
                        }`}
                      >
                        {studyingStyle && (
                          <span
                            className={`h-2 w-2 rounded-full shrink-0 ${studyingStyle.dotClass}`}
                          />
                        )}
                        {payWin ? payWin.label : eff}
                      </span>
                      {job.endDate && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="font-mono text-slate-500 font-tabular">
                            Ends {formatScheduleDisplay(job.endDate)}
                          </span>
                        </>
                      )}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Interactive Quick Shortcuts */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {(
          [
            {
              tab: 'extract' as const,
              icon: FileUp,
              title: 'Extract PDF',
              desc: 'Pull dates, grade, salary & qualifications from any circular.',
            },
            {
              tab: 'ledger' as const,
              icon: ListChecks,
              title: 'Applications Ledger',
              desc: 'Update payments, User IDs, passwords, and admit notes.',
            },
            {
              tab: 'profile' as const,
              icon: UserRound,
              title: 'Autofill Profile',
              desc: 'Keep your reusable personal and academic fields updated.',
            },
            {
              tab: 'extension' as const,
              icon: Download,
              title: 'Chrome Extension',
              desc: 'Download the mini-app with repeating 72h payment alerts.',
            },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.tab}
              type="button"
              onClick={() => onNavigate(item.tab, 'all')}
              className="group rounded-xl border border-slate-200 bg-white p-5 text-left transition-all duration-150 hover:-translate-y-0.5 hover:border-teal-600/70 hover:shadow-sm"
            >
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-teal-50 text-teal-700 transition-colors group-hover:bg-teal-700 group-hover:text-white">
                <Icon className="h-5 w-5" />
              </span>
              <div className="mt-3.5 flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-900 group-hover:text-teal-800">
                  {item.title}
                </p>
                <ArrowUpRight className="h-4 w-4 text-slate-300 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-teal-700" />
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                {item.desc}
              </p>
            </button>
          );
        })}
      </section>
    </div>
  );
}
