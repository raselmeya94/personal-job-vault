import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Briefcase,
  CalendarClock,
  ExternalLink,
  FileUp,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import type {
  GovJobDetails,
  GovJobOrgSummary,
  GovJobPostSummary,
  JobRecord,
} from '../types';
import { formatScheduleDisplay, getDeadlineInfo } from '../lib/deadlines';
import { PdfCanvasViewer } from './PdfCanvasViewer';
import { fetchPdfBytesViaProxy, PdfProxyError } from '../lib/pdfPreview';
import { notifyError } from '../lib/notify';
import { buildGovUrl, parseGovRoute, type GovRouteState } from '../lib/routes';

interface GovCircularsViewProps {
  token: string;
  jobs: JobRecord[];
  onStudyCircular: (job: GovJobDetails) => void;
  onAuthExpired: () => void;
}

const GOV_CACHE_KEY = 'jobvault.govCircularsCache.v1';

interface GovCircularsCache {
  dateKey: string;
  syncedAt: number;
  orgs: GovJobOrgSummary[];
  posts: GovJobPostSummary[];
}

function readGovHistoryState(): GovRouteState | null {
  if (typeof window === 'undefined') return null;
  const fromUrl = parseGovRoute(window.location.pathname, window.location.search);
  if (fromUrl.orgId || fromUrl.search || fromUrl.jobId) return fromUrl;
  const raw = window.history.state?.jvGov;
  if (!raw || typeof raw !== 'object') return null;
  return {
    orgId: typeof raw.orgId === 'number' && raw.orgId > 0 ? raw.orgId : null,
    search: typeof raw.search === 'string' ? raw.search : '',
    jobId: typeof raw.jobId === 'number' && raw.jobId > 0 ? raw.jobId : null,
  };
}

function getBstDateKey(ms = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

function readGovCache(): GovCircularsCache | null {
  try {
    const raw = window.localStorage.getItem(GOV_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GovCircularsCache>;
    if (
      typeof parsed?.dateKey !== 'string' ||
      typeof parsed?.syncedAt !== 'number' ||
      !Array.isArray(parsed?.orgs) ||
      !Array.isArray(parsed?.posts)
    ) {
      return null;
    }
    return parsed as GovCircularsCache;
  } catch {
    return null;
  }
}

function writeGovCache(orgs: GovJobOrgSummary[], posts: GovJobPostSummary[]): GovCircularsCache {
  const entry: GovCircularsCache = {
    dateKey: getBstDateKey(),
    syncedAt: Date.now(),
    orgs,
    posts,
  };
  try {
    window.localStorage.setItem(GOV_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // ignore storage quota errors
  }
  return entry;
}

function formatLastSynced(syncedAt: number | null): string {
  if (!syncedAt) return '';
  const sameDay = getBstDateKey(syncedAt) === getBstDateKey();
  const timeStr = new Date(syncedAt).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  return sameDay ? `Synced today, ${timeStr}` : `Synced ${getBstDateKey(syncedAt)}, ${timeStr}`;
}

export function GovCircularsView({
  token,
  jobs,
  onStudyCircular,
  onAuthExpired,
}: GovCircularsViewProps) {
  const initialCache = useMemo(() => (typeof window !== 'undefined' ? readGovCache() : null), []);
  const initialHistory = useMemo(() => readGovHistoryState(), []);
  const [searchInput, setSearchInput] = useState(() => initialHistory?.search || '');
  const [search, setSearch] = useState(() => initialHistory?.search || '');
  const [orgs, setOrgs] = useState<GovJobOrgSummary[]>(() => initialCache?.orgs || []);
  const [posts, setPosts] = useState<GovJobPostSummary[]>(() => initialCache?.posts || []);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(() => initialCache?.syncedAt || null);
  const [selectedOrg, setSelectedOrg] = useState<GovJobOrgSummary | null>(() => {
    if (!initialHistory?.orgId || !initialCache?.orgs?.length) return null;
    return initialCache.orgs.find((o) => o.id === initialHistory.orgId) || null;
  });
  const [selectedJob, setSelectedJob] = useState<GovJobDetails | null>(null);
  const [loading, setLoading] = useState(
    () =>
      !(
        !initialHistory?.search &&
        !initialHistory?.orgId &&
        initialCache &&
        initialCache.dateKey === getBstDateKey() &&
        initialCache.orgs.length > 0
      )
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewBytes, setPreviewBytes] = useState<Uint8Array | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewPageCount, setPreviewPageCount] = useState(0);
  const [reloadTick, setReloadTick] = useState(0);
  const forceRefreshRef = useRef(false);
  const openJobReqIdRef = useRef(0);
  const orgsRef = useRef<GovJobOrgSummary[]>(orgs);
  orgsRef.current = orgs;
  const pendingRestoreOrgIdRef = useRef<number | null>(
    initialHistory?.orgId && !selectedOrg ? initialHistory.orgId : null
  );
  const [nowTick, setNowTick] = useState(0);
  const [sortBy, setSortBy] = useState('default');

  const savedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const job of jobs) {
      keys.add(`${job.organization.trim().toLowerCase()}::${job.postName.trim().toLowerCase()}`);
    }
    return keys;
  }, [jobs]);

  const authHeaders = { Authorization: `Bearer ${token}` };

  useEffect(() => {
    let cancelled = false;
    const isDefaultList = !search && !selectedOrg;
    const isManualRefresh = forceRefreshRef.current;
    forceRefreshRef.current = false;

    if (isDefaultList && !isManualRefresh) {
      const cached = readGovCache();
      if (cached && cached.dateKey === getBstDateKey() && cached.orgs.length > 0) {
        setOrgs(cached.orgs);
        setPosts(cached.posts);
        setLastSyncedAt(cached.syncedAt);
        setError(null);
        setLoading(false);
        return () => {
          cancelled = true;
        };
      }
    }

    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams();
        if (search) qs.set('search', search);
        else if (selectedOrg) qs.set('orgId', String(selectedOrg.id));
        if (isManualRefresh) qs.set('refresh', '1');
        const res = await fetch(`/api/gov-circulars${qs.toString() ? `?${qs}` : ''}`, {
          headers: authHeaders,
        });
        if (res.status === 401) {
          onAuthExpired();
          return;
        }
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
          throw new Error(
            'Backend API (/api/gov-circulars) returned HTML instead of JSON. Make sure api/index.ts and vercel.json are pushed and redeployed on Vercel.'
          );
        }
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error(json?.error || 'Could not load government jobs.');
        if (!json || typeof json !== 'object') {
          throw new Error('Could not parse government jobs response from server.');
        }
        if (cancelled) return;
        if (Array.isArray(json.orgs)) {
          const nextPosts = Array.isArray(json.posts) ? json.posts : [];
          setOrgs(json.orgs);
          setPosts(nextPosts);
          if (isDefaultList && json.orgs.length > 0) {
            const saved = writeGovCache(json.orgs, nextPosts);
            setLastSyncedAt(saved.syncedAt);
          }
        } else {
          setPosts(Array.isArray(json.posts) ? json.posts : []);
        }
      } catch (err: any) {
        if (!cancelled) {
          setError(err?.message || 'Could not load government jobs.');
          notifyError(err, 'Could not load government jobs');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [token, search, selectedOrg?.id, reloadTick, onAuthExpired]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick((n) => n + 1), 30000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl?.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const pushGovHistory = (next: GovRouteState) => {
    if (typeof window === 'undefined') return;
    const targetUrl = buildGovUrl(next);
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    const prev = readGovHistoryState();
    if (
      currentUrl === targetUrl &&
      prev &&
      prev.orgId === next.orgId &&
      prev.search === next.search &&
      prev.jobId === next.jobId
    ) {
      return;
    }
    window.history.pushState(
      { ...(window.history.state || {}), jvTab: 'govjobs', jvGov: next },
      '',
      targetUrl
    );
  };

  const clearSelectedJob = () => {
    openJobReqIdRef.current += 1;
    setDetailLoading(false);
    setPreviewLoading(false);
    setPreviewError(null);
    setPreviewBytes(null);
    setPreviewPageCount(0);
    setPreviewUrl((prev) => {
      if (prev?.startsWith('blob:')) URL.revokeObjectURL(prev);
      return null;
    });
    setSelectedJob(null);
  };

  const goBackFromJob = () => {
    const cur = readGovHistoryState();
    if (cur?.jobId) {
      window.history.back();
      return;
    }
    clearSelectedJob();
  };

  const goBackToOrganizations = () => {
    const cur = readGovHistoryState();
    if (cur && (cur.orgId || cur.search) && !cur.jobId) {
      window.history.back();
      return;
    }
    clearSelectedJob();
    setSearchInput('');
    setSearch('');
    setSelectedOrg(null);
    pushGovHistory({ orgId: null, search: '', jobId: null });
  };

  const openJob = async (jobId: number, pushHistory = true) => {
    const reqId = ++openJobReqIdRef.current;
    if (pushHistory) {
      pushGovHistory({
        orgId: selectedOrg?.id ?? null,
        search,
        jobId,
      });
    }
    setDetailLoading(true);
    setPreviewError(null);
    setPreviewBytes(null);
    setPreviewPageCount(0);
    setPreviewUrl((prev) => {
      if (prev?.startsWith('blob:')) URL.revokeObjectURL(prev);
      return null;
    });
    try {
      const res = await fetch(`/api/gov-circulars/${jobId}`, { headers: authHeaders });
      if (openJobReqIdRef.current !== reqId) return;
      if (res.status === 401) {
        onAuthExpired();
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (openJobReqIdRef.current !== reqId) return;
      if (!res.ok) throw new Error(json?.error || 'Could not load that job circular.');
      const job = json.job as GovJobDetails;
      setSelectedJob(job);
      if (!job?.circularPdfUrl) {
        setPreviewError('This post has no circular PDF on Teletalk yet.');
        return;
      }
      setPreviewLoading(true);
      const { bytes, mimeType } = await fetchPdfBytesViaProxy(job.circularPdfUrl, token);
      if (openJobReqIdRef.current !== reqId) return;
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mimeType || 'application/pdf' }));
      setPreviewBytes(bytes);
      setPreviewUrl(blobUrl);
    } catch (err: any) {
      if (openJobReqIdRef.current !== reqId) return;
      if (err instanceof PdfProxyError && err.status === 401) {
        onAuthExpired();
        return;
      }
      setPreviewError(err?.message || 'Could not open this circular.');
      notifyError(err, 'Could not open this circular');
    } finally {
      if (openJobReqIdRef.current === reqId) {
        setDetailLoading(false);
        setPreviewLoading(false);
      }
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const currentGov: GovRouteState = {
      orgId: initialHistory?.orgId ?? null,
      search: initialHistory?.search || '',
      jobId: initialHistory?.jobId ?? null,
    };
    const canonicalUrl = buildGovUrl(currentGov);
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (!window.history.state?.jvGov || currentUrl !== canonicalUrl) {
      window.history.replaceState(
        {
          ...(window.history.state || {}),
          jvTab: 'govjobs',
          jvGov: currentGov,
        },
        '',
        canonicalUrl
      );
    }
    if (initialHistory?.jobId) {
      void openJob(initialHistory.jobId, false);
    }

    const onPopState = (event: PopStateEvent) => {
      if (event.state?.jvTab && event.state.jvTab !== 'govjobs') return;
      const fromUrl = parseGovRoute(window.location.pathname, window.location.search);
      const next = (event.state?.jvGov as GovRouteState | undefined) || fromUrl;
      if (!next) {
        clearSelectedJob();
        setSelectedOrg(null);
        setSearch('');
        setSearchInput('');
        return;
      }
      setSearch(next.search || '');
      setSearchInput(next.search || '');
      if (next.orgId) {
        const match = orgsRef.current.find((o) => o.id === next.orgId) || null;
        setSelectedOrg(match);
        pendingRestoreOrgIdRef.current = match ? null : next.orgId;
      } else {
        setSelectedOrg(null);
        pendingRestoreOrgIdRef.current = null;
      }
      if (next.jobId) {
        void openJob(next.jobId, false);
      } else {
        clearSelectedJob();
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => {
      openJobReqIdRef.current += 1;
      window.removeEventListener('popstate', onPopState);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const restoreId = pendingRestoreOrgIdRef.current;
    if (!restoreId || orgs.length === 0) return;
    const match = orgs.find((o) => o.id === restoreId);
    if (match) {
      pendingRestoreOrgIdRef.current = null;
      setSelectedOrg(match);
    }
  }, [orgs]);

  const showingSearch = Boolean(search);
  const showingOrg = Boolean(selectedOrg) && !showingSearch;
  const orgDeadlines = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const post of posts) {
      if (!post.orgId || !post.endDate) continue;
      const list = map.get(post.orgId) || [];
      if (!list.includes(post.endDate)) list.push(post.endDate);
      map.set(post.orgId, list);
    }
    for (const list of map.values()) list.sort();
    return map;
  }, [posts, nowTick]);
  const visiblePosts = useMemo(() => {
    const list = showingSearch || showingOrg ? [...posts] : [];
    if (sortBy === 'name') list.sort((a, b) => a.postName.localeCompare(b.postName));
    else if (sortBy === 'vacancies') {
      list.sort((a, b) => (Number(b.vacancies) || 0) - (Number(a.vacancies) || 0) || a.postName.localeCompare(b.postName));
    } else if (sortBy === 'deadline' || sortBy === 'deadline-desc') {
      list.sort((a, b) => {
        if (!a.endDate && !b.endDate) return 0;
        if (!a.endDate) return 1;
        if (!b.endDate) return -1;
        return sortBy === 'deadline' ? a.endDate.localeCompare(b.endDate) : b.endDate.localeCompare(a.endDate);
      });
    }
    return list;
  }, [posts, showingSearch, showingOrg, sortBy]);
  const visibleOrgs = useMemo(() => {
    const list = [...orgs];
    if (sortBy === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
    else if (sortBy === 'openings') list.sort((a, b) => b.openings - a.openings || a.name.localeCompare(b.name));
    else if (sortBy === 'deadline' || sortBy === 'deadline-desc') {
      list.sort((a, b) => {
        const aEnd = (orgDeadlines.get(a.id) || [])[0] || '';
        const bEnd = (orgDeadlines.get(b.id) || [])[0] || '';
        if (!aEnd && !bEnd) return 0;
        if (!aEnd) return 1;
        if (!bEnd) return -1;
        return sortBy === 'deadline' ? aEnd.localeCompare(bEnd) : bEnd.localeCompare(aEnd);
      });
    }
    return list;
  }, [orgs, orgDeadlines, sortBy]);

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="inline-flex items-center gap-1.5 rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800 ring-1 ring-teal-200">
              <Briefcase className="h-3.5 w-3.5" />
              Live from Teletalk Alljobs
            </p>
            <h1 className="mt-3 text-2xl font-bold">Government job circulars</h1>
            <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
              Running government posts from Alljobs by Teletalk. Open a circular, study it here,
              extract the details into your vault, then continue to apply.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {lastSyncedAt && (
              <span className="text-[11px] font-medium text-slate-500">
                {formatLastSynced(lastSyncedAt)}
              </span>
            )}
            <a
              href="https://alljobs.teletalk.com.bd/jobs/government"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Open Teletalk
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <button
              type="button"
              onClick={() => {
                forceRefreshRef.current = true;
                setReloadTick((n) => n + 1);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        <form
          className="mt-5 flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = searchInput.trim();
            clearSelectedJob();
            setSelectedOrg(null);
            setSearch(trimmed);
            pushGovHistory({ orgId: null, search: trimmed, jobId: null });
          }}
        >
          <label className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search organization, post, or keyword"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-teal-500 focus:bg-white"
            />
          </label>
          <button
            type="submit"
            className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
          >
            Search
          </button>
          {(search || selectedOrg) && (
            <button
              type="button"
              onClick={goBackToOrganizations}
              className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              All organizations
            </button>
          )}
        </form>
      </section>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {selectedJob ? (
        <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <div className="space-y-4 xl:col-span-5">
            <button
              type="button"
              onClick={goBackFromJob}
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-teal-800 hover:underline"
            >
              <ArrowLeft className="h-4 w-4" />
              {selectedOrg || search ? 'Back to posts' : 'Back to organizations'}
            </button>
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5">
              <div className="flex items-start gap-3">
                {selectedJob.logoUrl ? (
                  <img
                    src={selectedJob.logoUrl}
                    alt=""
                    className="h-14 w-14 rounded-xl border border-slate-200 object-contain p-1"
                  />
                ) : (
                  <span className="flex h-14 w-14 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
                    <Briefcase className="h-6 w-6" />
                  </span>
                )}
                <div className="min-w-0">
                  <h2 className="text-lg font-bold text-slate-900">{selectedJob.postName}</h2>
                  {selectedJob.postNameBn && (
                    <p className="text-sm text-slate-600">{selectedJob.postNameBn}</p>
                  )}
                  <p className="mt-1 text-sm font-medium text-slate-700">{selectedJob.orgName}</p>
                </div>
              </div>

              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div className="rounded-xl bg-slate-50 p-3">
                  <dt className="text-xs text-slate-500">Vacancies</dt>
                  <dd className="mt-1 font-semibold">{selectedJob.vacancies || '—'}</dd>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <dt className="text-xs text-slate-500">Age limit</dt>
                  <dd className="mt-1 font-semibold">{selectedJob.ageLimit || '—'}</dd>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <dt className="text-xs text-slate-500">Apply start</dt>
                  <dd className="mt-1 font-semibold">{selectedJob.startDate ? formatScheduleDisplay(selectedJob.startDate) : '—'}</dd>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <dt className="text-xs text-slate-500">Deadline</dt>
                  <dd className="mt-1 font-semibold">{selectedJob.endDate ? formatScheduleDisplay(selectedJob.endDate) : '—'}</dd>
                </div>
              </dl>

              {selectedJob.circularRef && (
                <p className="mt-3 text-xs text-slate-500">
                  Circular / ADV: <span className="font-mono text-slate-700">{selectedJob.circularRef}</span>
                </p>
              )}

              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!selectedJob.circularPdfUrl}
                  onClick={() => selectedJob.circularPdfUrl && onStudyCircular(selectedJob)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  <FileUp className="h-4 w-4" />
                  Study & extract
                </button>
                {selectedJob.applyUrl && (
                  <a
                    href={selectedJob.applyUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3.5 py-2 text-sm font-semibold text-teal-800 hover:bg-teal-100"
                  >
                    Apply now
                    <ExternalLink className="h-4 w-4" />
                  </a>
                )}
                <a
                  href={selectedJob.teletalkUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Teletalk page
                  <ExternalLink className="h-4 w-4" />
                </a>
              </div>
            </div>
          </div>

          <div className="xl:col-span-7">
            <div className="sticky top-20 overflow-hidden rounded-2xl border border-slate-200/80 bg-white">
              <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
                <p className="text-sm font-semibold text-slate-800">Circular PDF</p>
                <p className="text-xs font-medium text-slate-500">
                  {previewPageCount > 0
                    ? `${previewPageCount} page${previewPageCount === 1 ? '' : 's'} · scroll to read all`
                    : 'Scroll inside this pane to read every page'}
                </p>
              </div>
              <div className="h-[min(78vh,920px)] min-h-[480px] overflow-auto overscroll-contain bg-slate-50">
                {detailLoading || previewLoading ? (
                  <p className="p-6 text-sm text-slate-500">Loading circular...</p>
                ) : previewError ? (
                  <p className="p-6 text-sm text-red-700">{previewError}</p>
                ) : previewBytes || previewUrl ? (
                  <PdfCanvasViewer
                    data={previewBytes}
                    url={previewUrl}
                    zoom={1}
                    externalUrl={selectedJob.circularPdfUrl}
                    onPageCount={setPreviewPageCount}
                  />
                ) : (
                  <p className="p-6 text-sm text-slate-500">Select a post to read its circular.</p>
                )}
              </div>
            </div>
          </div>
        </section>
      ) : loading ? (
        <p className="text-sm text-slate-500">Loading running government jobs...</p>
      ) : showingSearch || showingOrg ? (
        <section className="space-y-3">
          <button
            type="button"
            onClick={goBackToOrganizations}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-teal-800 hover:underline"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to organizations
          </button>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-slate-900">
              {showingSearch ? `Search results for “${search}”` : selectedOrg?.name}
            </h2>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                Sort
                <select
                  value={sortBy === 'openings' ? 'default' : sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 outline-none focus:border-teal-500"
                >
                  <option value="default">Default</option>
                  <option value="deadline">Deadline: soonest</option>
                  <option value="deadline-desc">Deadline: latest</option>
                  <option value="name">Post name A–Z</option>
                  <option value="vacancies">Most vacancies</option>
                </select>
              </label>
              <span className="text-xs font-semibold text-slate-500">{visiblePosts.length} posts</span>
            </div>
          </div>
          {visiblePosts.length === 0 ? (
            <p className="rounded-xl border border-slate-200 bg-white px-4 py-6 text-sm text-slate-500">
              No running posts matched this view.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {visiblePosts.map((post) => {
                const deadline = getDeadlineInfo(post.endDate);
                const inLedger = savedKeys.has(
                  `${post.orgName.trim().toLowerCase()}::${post.postName.trim().toLowerCase()}`
                );
                return (
                  <button
                    key={post.id}
                    type="button"
                    onClick={() => void openJob(post.id)}
                    className="rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-teal-300 hover:shadow-lg"
                  >
                    <div className="flex items-start gap-3">
                      {post.logoUrl ? (
                        <img src={post.logoUrl} alt="" className="h-11 w-11 rounded-lg border border-slate-200 object-contain p-1" />
                      ) : (
                        <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
                          <Briefcase className="h-5 w-5" />
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-slate-900">{post.postName}</p>
                        <p className="truncate text-xs text-slate-500">{post.orgName}</p>
                        <div className="mt-2 flex flex-wrap gap-2 text-[11px] font-semibold">
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-slate-700">
                            <Users className="h-3 w-3" />
                            {post.vacancies || '—'} vacancies
                          </span>
                          {post.endDate && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-slate-700">
                              <CalendarClock className="h-3 w-3" />
                              {formatScheduleDisplay(post.endDate)}
                            </span>
                          )}
                          {deadline && (
                            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${deadline.expired ? 'bg-slate-100 text-slate-500' : deadline.urgent ? 'bg-amber-50 text-amber-800' : 'bg-teal-50 text-teal-800'}`}>
                              {deadline.label}
                            </span>
                          )}
                          {inLedger && (
                            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-indigo-700">In ledger</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-slate-900">Running organizations</h2>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                Sort
                <select
                  value={sortBy === 'vacancies' ? 'default' : sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 outline-none focus:border-teal-500"
                >
                  <option value="default">Default</option>
                  <option value="deadline">Deadline: soonest</option>
                  <option value="deadline-desc">Deadline: latest</option>
                  <option value="name">Name A–Z</option>
                  <option value="openings">Most openings</option>
                </select>
              </label>
              <span className="text-xs font-semibold text-slate-500">
                {orgs.length} organizations · {orgs.reduce((sum, org) => sum + org.openings, 0)} posts
              </span>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {visibleOrgs.map((org) => {
              const endDates = orgDeadlines.get(org.id) || [];
              const endDate = endDates[0] || '';
              const deadline = endDate ? getDeadlineInfo(endDate) : null;
              return (
                <button
                  key={org.id}
                  type="button"
                  onClick={() => {
                    clearSelectedJob();
                    setSearchInput('');
                    setSearch('');
                    setSelectedOrg(org);
                    pushGovHistory({ orgId: org.id, search: '', jobId: null });
                  }}
                  className="rounded-2xl border border-slate-200/80 bg-white p-5 text-center shadow-sm transition hover:-translate-y-0.5 hover:border-teal-300 hover:shadow-lg"
                >
                  {org.logoUrl ? (
                    <img src={org.logoUrl} alt="" className="mx-auto h-16 w-16 rounded-full border border-slate-200 object-contain p-1" />
                  ) : (
                    <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-teal-50 text-teal-700">
                      <Briefcase className="h-7 w-7" />
                    </span>
                  )}
                  <h3 className="mt-3 text-sm font-bold text-slate-900">{org.name}</h3>
                  {org.nameBn && <p className="mt-1 text-xs text-slate-500">{org.nameBn}</p>}
                  <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
                    <Briefcase className="h-3.5 w-3.5 text-teal-700" />
                    Openings: {org.openings}
                  </p>
                  {endDates.map((date) => (
                    <p key={date} className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
                      <CalendarClock className="h-3.5 w-3.5 text-teal-700" />
                      {formatScheduleDisplay(date)}
                    </p>
                  ))}
                  {deadline && (
                    <p className={`mt-2 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${deadline.expired ? 'bg-slate-100 text-slate-500' : deadline.urgent ? 'bg-amber-50 text-amber-800' : 'bg-teal-50 text-teal-800'}`}>
                      {deadline.label}
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
