import { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowRight,
  ArrowUpRight,
  Briefcase,
  CalendarClock,
  CheckCircle2,
  KeyRound,
  Clock,
  Download,
  ExternalLink,
  FileUp,
  ListChecks,
  UserRound,
} from 'lucide-react';
import type { AutofillProfile, JobRecord, SheetMetadata } from '../types';
import type { LedgerFilterKey } from './ApplicationsLedger';
import type { WorkspaceTab } from './AppHeader';
import { PaymentCountdown } from './PaymentCountdown';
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
    tab: WorkspaceTab,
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

  // Tick every second so the live h:m:s payment countdowns keep running without a refresh.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, []);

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
  }, [jobs, tick]);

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
      <section className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-teal-700 via-teal-600 to-indigo-600 px-6 py-8 text-white shadow-[0_24px_60px_-28px_rgba(13,148,136,0.9)] sm:px-9 sm:py-10">
        <div className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full bg-white/10 blur-2xl" />
        <div className="pointer-events-none absolute -bottom-24 left-1/3 h-56 w-56 rounded-full bg-indigo-300/20 blur-3xl" />
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(rgba(255,255,255,0.12)_1px,transparent_1px)] [background-size:18px_18px] opacity-40" />
        <div className="relative flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="max-w-2xl">
            <p className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-medium text-teal-50 ring-1 ring-white/25 backdrop-blur">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" />
              {todayLabel}
            </p>
            <h1
              className="mt-3 text-3xl font-extrabold tracking-tight sm:text-4xl"
              style={{ textWrap: 'balance' }}
            >
              {greeting}, {name} <span className="inline-block origin-bottom-right animate-[wave_2.4s_ease-in-out_infinite]">👋</span>
            </h1>
            <p className="mt-3 text-[15px] leading-relaxed text-teal-50/90">
              {statusLine}
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full bg-white/15 px-3 py-1 ring-1 ring-white/20">Vault: {sheetMeta.title}</span>
              <span className="rounded-full bg-white/15 px-3 py-1 font-mono ring-1 ring-white/20 font-tabular">
                Autofill {profileStats.filled}/{profileStats.total} ready
              </span>
              <a
                href={sheetMeta.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1 font-semibold text-teal-800 shadow-sm hover:bg-teal-50"
              >
                Open Google Sheet
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('govjobs')}
              className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-3 text-sm font-bold text-teal-800 shadow-lg shadow-teal-900/20 transition-all hover:-translate-y-0.5 hover:shadow-xl whitespace-nowrap"
            >
              <Briefcase className="h-4 w-4" />
              Gov job circulars
            </button>
            <button
              type="button"
              onClick={() => onNavigate('extract')}
              className="inline-flex items-center gap-2 rounded-xl border border-white/40 bg-white/10 px-5 py-3 text-sm font-semibold text-white backdrop-blur transition-all hover:bg-white/20 whitespace-nowrap"
            >
              <FileUp className="h-4 w-4" />
              Add new circular
            </button>
            <button
              type="button"
              onClick={() => onNavigate('ledger', 'all')}
              className="inline-flex items-center gap-2 rounded-xl border border-white/40 bg-white/10 px-5 py-3 text-sm font-semibold text-white backdrop-blur transition-all hover:bg-white/20 whitespace-nowrap"
            >
              Open ledger
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </section>

      {/* Interactive 4-Metric Summary Strip */}
      <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {(
          [
            { label: 'Total applications', value: summary.total, hint: 'Saved in your sheet', filter: 'all', icon: ListChecks, chip: 'from-slate-700 to-slate-500', glow: 'hover:shadow-slate-300/60' },
            { label: 'Unpaid (72h window)', value: summary.unpaid, hint: summary.unpaid > 0 ? 'Pay before cancellation' : 'No unpaid items', filter: 'pending', icon: Clock, chip: 'from-amber-500 to-orange-500', glow: 'hover:shadow-amber-200/70' },
            { label: 'Closing this week', value: summary.closingSoon, hint: 'Within the next 7 days', filter: 'studying', icon: CalendarClock, chip: 'from-sky-500 to-indigo-500', glow: 'hover:shadow-sky-200/70' },
            { label: 'Admit keys stored', value: summary.keysStored, hint: 'User ID & password saved', filter: 'ready', icon: KeyRound, chip: 'from-teal-500 to-emerald-500', glow: 'hover:shadow-teal-200/70' },
          ] as const
        ).map(({ label, value, hint, filter, icon: Icon, chip, glow }) => (
          <button
            key={label}
            type="button"
            onClick={() => onNavigate('ledger', filter)}
            className={`group relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-5 text-left shadow-sm transition-all duration-200 hover:-translate-y-1 hover:shadow-xl ${glow} focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600/40`}
          >
            <div className={`pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full bg-gradient-to-br ${chip} opacity-10 transition-opacity group-hover:opacity-20`} />
            <div className="flex items-center justify-between gap-2">
              <span className={`flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br ${chip} text-white shadow-md`}>
                <Icon className="h-5 w-5" />
              </span>
              <ArrowUpRight className="h-4 w-4 text-slate-300 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-slate-700" />
            </div>
            <p className="mt-4 font-display text-3xl font-extrabold text-slate-900 font-tabular">
              {loading ? '—' : value}
            </p>
            <p className="mt-0.5 text-sm font-semibold text-slate-700">{label}</p>
            <p className="mt-0.5 text-xs text-slate-500">{hint}</p>
          </button>
        ))}
      </section>

      {/* Middle 2-Column Summary: Reminders + Stage Breakdown */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="rounded-2xl border border-slate-200/80 bg-white p-6 lg:col-span-7">
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-3">
            <h2 className="flex items-center gap-2.5 text-base font-bold text-slate-900">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-red-500 to-amber-500 text-white shadow-sm">
                <Clock className="h-4 w-4" />
              </span>
              Reminders &amp; priorities
              {summary.urgent.length > 0 && (
                <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700 ring-1 ring-red-200">
                  {summary.urgent.length}
                </span>
              )}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('ledger')}
              className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800 ring-1 ring-teal-200 hover:bg-teal-100 whitespace-nowrap shrink-0"
            >
              Review in ledger
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>

          {loading ? (
            <div className="mt-4 space-y-2.5">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-md bg-slate-100" />
              ))}
            </div>
          ) : summary.urgent.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-10 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-500 to-emerald-500 text-white shadow-lg shadow-teal-500/30">
                <CheckCircle2 className="h-7 w-7" />
              </span>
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
            <ul className="mt-3 space-y-2.5">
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
                    className={`group flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border border-l-4 bg-white px-3.5 py-3 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md ${
                      item.severity === 'critical'
                        ? 'border-slate-200 border-l-red-500'
                        : 'border-slate-200 border-l-amber-400'
                    }`}
                  >
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="truncate text-sm font-semibold text-slate-900 group-hover:text-teal-800">
                        {item.postName}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-slate-500">
                        {item.organization || 'Saved application'}
                      </p>
                    </div>
                    {item.payment ? (
                      <PaymentCountdown info={item.payment} />
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-800">
                        <Clock className="h-3.5 w-3.5" />
                        {item.message}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200/80 bg-white p-6 lg:col-span-5">
          <div className="border-b border-slate-200 pb-3">
            <h2 className="flex items-center gap-2.5 text-base font-bold text-slate-900">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-teal-500 to-indigo-500 text-white shadow-sm">
                <ListChecks className="h-4 w-4" />
              </span>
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
                  <div className="mt-1.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-100 shadow-inner">
                    <div
                      className={`h-full rounded-full bg-gradient-to-r from-white/30 to-transparent transition-all duration-700 ${row.barClass}`}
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
            <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-100 shadow-inner">
              <div
                className="h-full rounded-full bg-gradient-to-r from-teal-500 to-indigo-500 transition-all duration-700"
                style={{ width: `${profileStats.pct}%` }}
              />
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              {profileStats.filled} of {profileStats.total} fields ready for
              one-click form filling.
            </p>
          </div>
        </section>
      </div>

      {/* Recently Updated Snapshot (Read-only Summary) */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-6">
        <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-3">
          <div>
            <h2 className="flex items-center gap-2.5 text-base font-bold text-slate-900">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-sky-500 to-indigo-500 text-white shadow-sm">
                <Clock className="h-4 w-4" />
              </span>
              Recent activity
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Latest entries synced from your Google Sheet.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('ledger')}
            className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800 ring-1 ring-teal-200 hover:bg-teal-100 whitespace-nowrap shrink-0"
          >
            View full ledger
            <ArrowRight className="h-3 w-3" />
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
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${
                          payWin?.critical || eff === 'Expired'
                            ? 'bg-red-50 text-red-700 ring-red-200'
                            : eff === 'Past Deadline - Needs Setup'
                              ? 'bg-rose-50 text-rose-700 ring-rose-200'
                              : eff === 'Paid & Confirmed' ||
                                  eff === 'Admit Card Ready'
                                ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                                : eff === 'Applied - Payment Pending'
                                  ? 'bg-amber-50 text-amber-700 ring-amber-200'
                                  : studyingStyle
                                    ? `bg-slate-50 ring-slate-200 ${studyingStyle.textClass}`
                                    : 'bg-slate-50 text-slate-600 ring-slate-200'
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
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {(
          [
            {
              tab: 'govjobs' as const,
              icon: Briefcase,
              title: 'Gov Jobs',
              desc: 'Browse running Teletalk government circulars and study them here.',
            },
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
              className="group relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-5 text-left shadow-sm transition-all duration-200 hover:-translate-y-1 hover:border-teal-300 hover:shadow-xl hover:shadow-teal-100"
            >
              <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-teal-500 via-emerald-400 to-indigo-500 opacity-0 transition-opacity group-hover:opacity-100" />
              <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-teal-50 to-indigo-50 text-teal-700 ring-1 ring-teal-100 transition-all group-hover:scale-110 group-hover:from-teal-600 group-hover:to-indigo-500 group-hover:text-white">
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
