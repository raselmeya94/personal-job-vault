import type { WorkspaceTab } from '../components/AppHeader';
import type { LedgerFilterKey } from '../components/ApplicationsLedger';

export interface GovRouteState {
  orgId: number | null;
  search: string;
  jobId: number | null;
}

export interface ParsedRoute {
  tab: WorkspaceTab;
  ledgerFilter: LedgerFilterKey | null;
  gov: GovRouteState;
}

const VALID_LEDGER_FILTERS = new Set<LedgerFilterKey>([
  'all',
  'studying',
  'needs_setup',
  'pending',
  'ready',
  'done',
]);

export const TAB_PATHS: Record<WorkspaceTab, string> = {
  home: '/home',
  govjobs: '/gov-jobs',
  ledger: '/ledger',
  extract: '/extract',
  profile: '/autofill',
  extension: '/extension',
};

function parsePositiveInt(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function buildTabUrl(tab: WorkspaceTab, ledgerFilter?: LedgerFilterKey | null, preserveSearch = ''): string {
  const path = TAB_PATHS[tab];
  if (tab === 'ledger' && ledgerFilter && ledgerFilter !== 'all') {
    const qs = new URLSearchParams({ filter: ledgerFilter });
    return `${path}?${qs.toString()}`;
  }
  if (tab === 'extract' && preserveSearch) {
    const existing = new URLSearchParams(preserveSearch);
    const extractUrl = existing.get('extract_url');
    if (extractUrl) {
      return `${path}?${new URLSearchParams({ extract_url: extractUrl }).toString()}`;
    }
  }
  return path;
}

export function buildGovUrl(gov: GovRouteState): string {
  const qs = new URLSearchParams();
  if (gov.jobId) {
    if (gov.orgId) qs.set('org', String(gov.orgId));
    else if (gov.search) qs.set('q', gov.search);
    const query = qs.toString();
    return `/gov-jobs/job/${gov.jobId}${query ? `?${query}` : ''}`;
  }
  if (gov.search) {
    qs.set('q', gov.search);
    return `/gov-jobs?${qs.toString()}`;
  }
  if (gov.orgId) {
    return `/gov-jobs/org/${gov.orgId}`;
  }
  return '/gov-jobs';
}

export function parseGovRoute(pathname: string, search: string): GovRouteState {
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  const qs = new URLSearchParams(search);
  const jobMatch = cleanPath.match(/^\/(?:gov-jobs|gov_jobs|govjobs)\/job\/(\d+)$/i);
  if (jobMatch) {
    return {
      jobId: parsePositiveInt(jobMatch[1]),
      orgId: parsePositiveInt(qs.get('org')),
      search: (qs.get('q') || '').trim(),
    };
  }
  const orgMatch = cleanPath.match(/^\/(?:gov-jobs|gov_jobs|govjobs)\/org\/(\d+)$/i);
  if (orgMatch) {
    return {
      orgId: parsePositiveInt(orgMatch[1]),
      search: '',
      jobId: null,
    };
  }
  return {
    orgId: null,
    search: (qs.get('q') || '').trim(),
    jobId: null,
  };
}

export function parseRouteFromLocation(
  pathname = typeof window !== 'undefined' ? window.location.pathname : '/',
  search = typeof window !== 'undefined' ? window.location.search : ''
): ParsedRoute {
  const cleanPath = pathname.replace(/\/+$/, '').toLowerCase() || '/';
  const qs = new URLSearchParams(search);
  const emptyGov: GovRouteState = { orgId: null, search: '', jobId: null };

  // Keep Chrome extension deep-link (?extract_url=...) opening Extract PDF
  const extractUrl = (qs.get('extract_url') || '').trim();
  if (extractUrl && /^https?:\/\//i.test(extractUrl)) {
    return { tab: 'extract', ledgerFilter: null, gov: emptyGov };
  }

  if (cleanPath === '/' || cleanPath === '/home') {
    return { tab: 'home', ledgerFilter: null, gov: emptyGov };
  }
  if (
    cleanPath === '/gov-jobs' ||
    cleanPath === '/gov_jobs' ||
    cleanPath === '/govjobs' ||
    cleanPath.startsWith('/gov-jobs/') ||
    cleanPath.startsWith('/gov_jobs/') ||
    cleanPath.startsWith('/govjobs/')
  ) {
    return {
      tab: 'govjobs',
      ledgerFilter: null,
      gov: parseGovRoute(pathname, search),
    };
  }
  if (cleanPath === '/ledger') {
    const rawFilter = (qs.get('filter') || '').trim() as LedgerFilterKey;
    return {
      tab: 'ledger',
      ledgerFilter: VALID_LEDGER_FILTERS.has(rawFilter) ? rawFilter : 'all',
      gov: emptyGov,
    };
  }
  if (cleanPath === '/extract' || cleanPath === '/extract-pdf') {
    return { tab: 'extract', ledgerFilter: null, gov: emptyGov };
  }
  if (cleanPath === '/autofill' || cleanPath === '/profile') {
    return { tab: 'profile', ledgerFilter: null, gov: emptyGov };
  }
  if (cleanPath === '/extension') {
    return { tab: 'extension', ledgerFilter: null, gov: emptyGov };
  }

  return { tab: 'home', ledgerFilter: null, gov: emptyGov };
}
