import { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { ExternalLink, LogOut } from 'lucide-react';
import {
  EMPTY_AUTOFILL_PROFILE,
  type AutofillProfile,
  type JobRecord,
  type SheetMetadata,
  type SpreadsheetSummary,
} from './types';
import { googleSignIn, initAuth, logout } from './lib/firebaseAuth';
import {
  WorkspaceApiError,
  appendJobRecord,
  createVaultSpreadsheet,
  deleteJobRecord,
  ensureVaultHeaders,
  fetchAutofillProfile,
  fetchJobRecords,
  fetchSheetMetadata,
  listAppSpreadsheets,
  saveAutofillProfile,
  updateJobRecord,
} from './lib/googleSheets';
import { isLockedExpired } from './lib/deadlines';
import { SignedOutLanding } from './components/SignedOutLanding';
import { SheetConnector } from './components/SheetConnector';
import { HomeSummaryView } from './components/HomeSummaryView';
import { ApplicationsLedger } from './components/ApplicationsLedger';
import { ExtractCircularView } from './components/ExtractCircularView';
import { AutofillProfileView } from './components/AutofillProfileView';
import { ExtensionStudioView } from './components/ExtensionStudioView';
import { ConfirmModal } from './components/ConfirmModal';

type WorkspaceTab = 'home' | 'ledger' | 'extract' | 'profile' | 'extension';

interface PendingConfirmation {
  title: string;
  description: string;
  confirmLabel: string;
  tone: 'primary' | 'danger';
  action: () => Promise<void>;
}

const SHEET_ID_PREF_KEY = 'jobvault_last_spreadsheet_id';

export default function App() {
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [initialExtractUrl] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    const raw = (new URLSearchParams(window.location.search).get('extract_url') || '').trim();
    return /^https?:\/\//i.test(raw) ? raw : '';
  });
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(() =>
    initialExtractUrl ? 'extract' : 'home'
  );
  const [spreadsheets, setSpreadsheets] = useState<SpreadsheetSummary[]>([]);
  const [sheetsLoading, setSheetsLoading] = useState(false);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);

  const [sheetMeta, setSheetMeta] = useState<SheetMetadata | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [profile, setProfile] = useState<AutofillProfile>({
    ...EMPTY_AUTOFILL_PROFILE,
  });

  const [mutating, setMutating] = useState(false);
  const [pendingConfirm, setPendingConfirm] =
    useState<PendingConfirmation | null>(null);
  const [feedback, setFeedback] = useState<{
    message: string;
    tone: 'ok' | 'error';
  } | null>(null);

  // Chrome Extension Web-Connect Bridge state
  const [pendingExtId, setPendingExtId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get('ext_connect') !== '1') return null;
    const extId = (params.get('ext_id') || '').trim();
    return /^[a-p]{32}$/.test(extId) ? extId : null;
  });
  const [extConnectState, setExtConnectState] = useState<
    'idle' | 'connecting' | 'connected' | 'error'
  >('idle');
  const [extConnectError, setExtConnectError] = useState<string | null>(null);

  const handleConnectExtension = () => {
    if (!pendingExtId || !token) return;
    const chromeApi = (window as any).chrome;
    if (!chromeApi?.runtime?.sendMessage) {
      setExtConnectState('error');
      setExtConnectError(
        'Open this page in Google Chrome with the JobVault extension installed and reloaded (v1.3).'
      );
      return;
    }
    setExtConnectState('connecting');
    setExtConnectError(null);
    chromeApi.runtime.sendMessage(
      pendingExtId,
      {
        type: 'JOBVAULT_CONNECT_SESSION',
        accessToken: token,
        expiresIn: 3500,
        email: user?.email || '',
        spreadsheetId: sheetMeta?.spreadsheetId || '',
        applicationsTabName: sheetMeta?.applicationsTabName || 'Applications',
        profileTabName: sheetMeta?.profileTabName || 'AutofillProfile',
      },
      (res: any) => {
        const lastError = chromeApi.runtime?.lastError?.message;
        if (lastError || !res?.ok) {
          setExtConnectState('error');
          setExtConnectError(
            lastError ||
              res?.error ||
              'Could not reach the extension. Make sure you reloaded v1.3 in chrome://extensions.'
          );
          return;
        }
        setExtConnectState('connected');
      }
    );
  };

  const showFeedback = useCallback(
    (message: string, tone: 'ok' | 'error' = 'ok') => {
      setFeedback({ message, tone });
      setTimeout(() => {
        setFeedback((curr) => (curr?.message === message ? null : curr));
      }, 4500);
    },
    []
  );

  const handleAuthExpired = useCallback(() => {
    setToken(null);
    setUser(null);
    setNeedsAuth(true);
    setAuthNotice(
      'Your Google session expired. Please sign in again to continue.'
    );
  }, []);

  const loadWorkspaceData = useCallback(
    async (accessToken: string, meta: SheetMetadata) => {
      setJobsLoading(true);
      setJobsError(null);
      try {
        await ensureVaultHeaders(accessToken, meta);
        const [rows, loadedProfile] = await Promise.all([
          fetchJobRecords(accessToken, meta),
          fetchAutofillProfile(accessToken, meta),
        ]);
        setJobs(rows);
        setProfile(loadedProfile);
      } catch (err: any) {
        if (err instanceof WorkspaceApiError && err.status === 401) {
          handleAuthExpired();
          return;
        }
        setJobsError(err?.message || 'Could not load data from Google Sheets.');
      } finally {
        setJobsLoading(false);
      }
    },
    [handleAuthExpired]
  );

  const loadSheetList = useCallback(
    async (accessToken: string, tryAutoOpen: boolean) => {
      setSheetsLoading(true);
      setSheetError(null);
      try {
        const list = await listAppSpreadsheets(accessToken);
        setSpreadsheets(list);

        if (tryAutoOpen) {
          let savedId = '';
          try {
            savedId = localStorage.getItem(SHEET_ID_PREF_KEY) || '';
          } catch {
            savedId = '';
          }
          const targetId =
            savedId && list.some((s) => s.id === savedId)
              ? savedId
              : savedId || list[0]?.id || '';
          if (targetId) {
            try {
              const meta = await fetchSheetMetadata(accessToken, targetId);
              setSheetMeta(meta);
              await loadWorkspaceData(accessToken, meta);
            } catch {
              setSheetMeta(null);
            }
          } else {
            // Automatically provision a fresh personal Google Sheet for first-time users
            try {
              setSheetBusy(true);
              const meta = await createVaultSpreadsheet(
                accessToken,
                'Personal Job Vault'
              );
              setSheetMeta(meta);
              try {
                localStorage.setItem(SHEET_ID_PREF_KEY, meta.spreadsheetId);
              } catch {
                // ignore storage restrictions
              }
              setSpreadsheets([
                {
                  id: meta.spreadsheetId,
                  name: meta.title,
                  url: meta.url,
                  modifiedTime: new Date().toISOString(),
                },
              ]);
              await loadWorkspaceData(accessToken, meta);
              showFeedback(
                `Created your personal Google Sheet: "${meta.title}".`
              );
            } catch (createErr: any) {
              if (createErr instanceof WorkspaceApiError && createErr.status === 401) {
                handleAuthExpired();
                return;
              }
              setSheetError(
                createErr?.message ||
                  'Could not automatically create your personal Google Sheet.'
              );
            } finally {
              setSheetBusy(false);
            }
          }
        }
      } catch (err: any) {
        if (err instanceof WorkspaceApiError && err.status === 401) {
          handleAuthExpired();
          return;
        }
        setSheetError(
          err?.message || 'Could not list your Google Drive spreadsheets.'
        );
      } finally {
        setSheetsLoading(false);
      }
    },
    [handleAuthExpired, loadWorkspaceData]
  );

  useEffect(() => {
    const unsubscribe = initAuth(
      (signedInUser, accessToken) => {
        setUser(signedInUser);
        setToken(accessToken);
        setNeedsAuth(false);
        setIsCheckingAuth(false);
        loadSheetList(accessToken, true);
      },
      () => {
        setUser(null);
        setToken(null);
        setSheetMeta(null);
        setJobs([]);
        setNeedsAuth(true);
        setIsCheckingAuth(false);
      }
    );
    return unsubscribe;
  }, [loadSheetList]);

  const handleLogin = async () => {
    setIsLoggingIn(true);
    setAuthNotice(null);
    try {
      const result = await googleSignIn();
      setToken(result.accessToken);
      setUser(result.user);
      setNeedsAuth(false);
      await loadSheetList(result.accessToken, true);
    } catch (err: any) {
      setAuthNotice(
        err?.message ||
          'Sign-in was cancelled or blocked. Please allow pop-ups and try again.'
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = async () => {
    await logout();
    setUser(null);
    setToken(null);
    setSheetMeta(null);
    setJobs([]);
    setProfile({ ...EMPTY_AUTOFILL_PROFILE });
    setNeedsAuth(true);
  };

  const handleCreateSpreadsheet = async (title: string) => {
    if (!token) return;
    setSheetBusy(true);
    setSheetError(null);
    try {
      const meta = await createVaultSpreadsheet(token, title);
      setSheetMeta(meta);
      try {
        localStorage.setItem(SHEET_ID_PREF_KEY, meta.spreadsheetId);
      } catch {
        // ignore storage restrictions
      }
      setSpreadsheets((prev) => [
        {
          id: meta.spreadsheetId,
          name: meta.title,
          url: meta.url,
          modifiedTime: new Date().toISOString(),
        },
        ...prev,
      ]);
      await loadWorkspaceData(token, meta);
      showFeedback(`Created "${meta.title}" in your Google Drive.`);
    } catch (err: any) {
      if (err instanceof WorkspaceApiError && err.status === 401) {
        handleAuthExpired();
        return;
      }
      setSheetError(err?.message || 'Could not create spreadsheet.');
    } finally {
      setSheetBusy(false);
    }
  };

  const handleSelectExistingSheet = async (spreadsheetId: string) => {
    if (!token) return;
    setSheetBusy(true);
    setSheetError(null);
    try {
      const meta = await fetchSheetMetadata(token, spreadsheetId);
      setSheetMeta(meta);
      try {
        localStorage.setItem(SHEET_ID_PREF_KEY, meta.spreadsheetId);
      } catch {
        // ignore
      }
      await loadWorkspaceData(token, meta);
      showFeedback(`Connected to "${meta.title}".`);
    } catch (err: any) {
      if (err instanceof WorkspaceApiError && err.status === 401) {
        handleAuthExpired();
        return;
      }
      setSheetError(
        err?.message || 'Could not open that spreadsheet. Check access and ID.'
      );
    } finally {
      setSheetBusy(false);
    }
  };

  const executeConfirmed = async () => {
    if (!pendingConfirm) return;
    setMutating(true);
    try {
      await pendingConfirm.action();
      setPendingConfirm(null);
    } catch (err: any) {
      if (err instanceof WorkspaceApiError && err.status === 401) {
        setPendingConfirm(null);
        handleAuthExpired();
        return;
      }
      showFeedback(err?.message || 'Google Sheets update failed.', 'error');
      setPendingConfirm(null);
    } finally {
      setMutating(false);
    }
  };

  const requestSaveNewJob = (record: JobRecord) => {
    if (!token || !sheetMeta) return;
    setPendingConfirm({
      title: 'Add application to Google Sheet?',
      description: `Append "${record.postName}"${
        record.organization ? ` (${record.organization})` : ''
      } to the "${sheetMeta.applicationsTabName}" tab of "${sheetMeta.title}".`,
      confirmLabel: 'Save row',
      tone: 'primary',
      action: async () => {
        await appendJobRecord(token, sheetMeta, record);
        const rows = await fetchJobRecords(token, sheetMeta);
        setJobs(rows);
        setActiveTab('ledger');
        showFeedback(`Saved "${record.postName}" to Google Sheets.`);
      },
    });
  };

  const requestUpdateJob = (updated: JobRecord) => {
    if (!token || !sheetMeta) return;
    const existing = jobs.find(
      (j) => j.id === updated.id && j.rowNumber === updated.rowNumber
    );
    if (existing && isLockedExpired(existing)) {
      showFeedback(
        'This application expired before applying, so status and payment updates are locked.',
        'error'
      );
      return;
    }
    setPendingConfirm({
      title: 'Update row in Google Sheet?',
      description: `Update row ${updated.rowNumber} for "${updated.postName}" (Status: ${updated.status}, Payment: ${updated.paymentStatus}${
        updated.userId ? `, User ID: ${updated.userId}` : ''
      }) inside "${sheetMeta.title}".`,
      confirmLabel: 'Confirm update',
      tone: 'primary',
      action: async () => {
        await updateJobRecord(token, sheetMeta, updated);
        const rows = await fetchJobRecords(token, sheetMeta);
        setJobs(rows);
        showFeedback(`Updated "${updated.postName}" in Google Sheets.`);
      },
    });
  };

  const requestDeleteJob = (job: JobRecord) => {
    if (!token || !sheetMeta || !job.rowNumber) return;
    setPendingConfirm({
      title: 'Delete application row?',
      description: `Permanently delete row ${job.rowNumber} ("${job.postName}"${
        job.organization ? ` — ${job.organization}` : ''
      }) from "${sheetMeta.title}". This cannot be undone.`,
      confirmLabel: 'Delete row',
      tone: 'danger',
      action: async () => {
        await deleteJobRecord(token, sheetMeta, job.rowNumber!);
        const rows = await fetchJobRecords(token, sheetMeta);
        setJobs(rows);
        showFeedback(`Deleted "${job.postName}" from Google Sheets.`);
      },
    });
  };

  const requestSaveProfile = (updatedProfile: AutofillProfile) => {
    if (!token || !sheetMeta) return;
    const filled = Object.values(updatedProfile).filter((v) => v.trim()).length;
    setPendingConfirm({
      title: 'Update autofill profile in Google Sheet?',
      description: `Save ${filled} profile field(s) to the "${
        sheetMeta.profileTabName || 'AutofillProfile'
      }" tab inside "${sheetMeta.title}". Your Chrome extension uses these values to autofill job portals.`,
      confirmLabel: 'Save profile',
      tone: 'primary',
      action: async () => {
        const nextMeta = await saveAutofillProfile(
          token,
          sheetMeta,
          updatedProfile
        );
        setSheetMeta(nextMeta);
        setProfile(updatedProfile);
        showFeedback('Autofill profile saved to Google Sheets.');
      },
    });
  };

  if (isCheckingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <p className="text-sm text-slate-500">Checking Google session...</p>
      </div>
    );
  }

  if (needsAuth) {
    return (
      <SignedOutLanding
        onSignIn={handleLogin}
        isSigningIn={isLoggingIn}
        notice={authNotice}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-8 px-6">
          {/* Zone 1: Single text wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            JobVault
          </button>

          {/* Zone 2: 5 concise single-line nav links */}
          {sheetMeta ? (
            <nav
              aria-label="Primary"
              className="flex items-center gap-6 overflow-x-auto text-sm font-medium"
            >
              {(
                [
                  ['home', 'Home'],
                  ['ledger', 'Ledger'],
                  ['extract', 'Extract PDF'],
                  ['profile', 'Autofill'],
                  ['extension', 'Extension'],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`border-b-2 py-5 transition-colors whitespace-nowrap shrink-0 ${
                    activeTab === tab
                      ? 'border-teal-700 text-teal-800'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </nav>
          ) : (
            <div />
          )}

          {/* Zone 3: 1 primary action */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          </div>
        </div>
      </header>

      {/* Quiet contextual sub-bar showing connected spreadsheet & account */}
      {sheetMeta && (
        <div className="border-b border-slate-200 bg-slate-100/70">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-6 py-2 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="font-medium text-slate-800">
                {sheetMeta.title}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{sheetMeta.applicationsTabName}</span>
              {user?.email && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{user.email}</span>
                </>
              )}
            </div>
            <div className="flex items-center gap-4 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setSheetMeta(null);
                  if (token) loadSheetList(token, false);
                }}
                className="font-medium text-slate-700 hover:text-slate-900 hover:underline whitespace-nowrap"
              >
                Switch sheet
              </button>
              <a
                href={sheetMeta.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-teal-800 hover:underline whitespace-nowrap"
              >
                Open in Google Sheets
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>
        </div>
      )}

      {pendingExtId && (
        <div className="mx-auto max-w-7xl px-6 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-teal-200 bg-teal-50 px-5 py-4">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-teal-950">
                {extConnectState === 'connected'
                  ? 'JobVault Chrome Extension connected!'
                  : 'Connect your JobVault Chrome Extension'}
              </p>
              <p className="mt-0.5 text-xs text-teal-900/80">
                {extConnectState === 'connected'
                  ? 'You can close this tab and open the JobVault extension icon — your Google Sheet and 72-hour alerts are active.'
                  : `Authorize extension (${pendingExtId.slice(0, 8)}...) to use your Google sign-in${
                      sheetMeta ? ` and "${sheetMeta.title}"` : ''
                    }.`}
              </p>
              {extConnectError && (
                <p className="mt-1.5 text-xs font-medium text-red-700">
                  {extConnectError}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setPendingExtId(null)}
                className="rounded-md border border-teal-300 bg-white px-3 py-1.5 text-xs font-medium text-teal-900 hover:bg-teal-100/50"
              >
                Dismiss
              </button>
              {extConnectState !== 'connected' && (
                <button
                  type="button"
                  disabled={extConnectState === 'connecting'}
                  onClick={handleConnectExtension}
                  className="rounded-md bg-teal-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                >
                  {extConnectState === 'connecting'
                    ? 'Connecting...'
                    : 'Connect Extension'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {feedback && (
        <div className="mx-auto max-w-7xl px-6 pt-4">
          <div
            role="status"
            className={`rounded-md border px-4 py-2.5 text-sm ${
              feedback.tone === 'error'
                ? 'border-red-200 bg-red-50 text-red-800'
                : 'border-teal-200 bg-teal-50 text-teal-900'
            }`}
          >
            {feedback.message}
          </div>
        </div>
      )}

      <main className="mx-auto max-w-7xl px-6 py-8">
        {!sheetMeta ? (
          <SheetConnector
            spreadsheets={spreadsheets}
            loading={sheetsLoading}
            busy={sheetBusy}
            error={sheetError}
            onRefresh={() => token && loadSheetList(token, false)}
            onCreateNew={handleCreateSpreadsheet}
            onSelectExisting={handleSelectExistingSheet}
          />
        ) : activeTab === 'home' ? (
          <HomeSummaryView
            user={user}
            sheetMeta={sheetMeta}
            jobs={jobs}
            profile={profile}
            loading={jobsLoading}
            onNavigate={setActiveTab}
          />
        ) : activeTab === 'ledger' ? (
          <ApplicationsLedger
            jobs={jobs}
            loading={jobsLoading}
            error={jobsError}
            onRefresh={() => token && loadWorkspaceData(token, sheetMeta)}
            onOpenExtract={() => setActiveTab('extract')}
            onRequestUpdate={requestUpdateJob}
            onRequestDelete={requestDeleteJob}
          />
        ) : activeTab === 'extract' ? (
          token && (
            <ExtractCircularView
              token={token}
              saving={mutating}
              initialPdfUrl={initialExtractUrl}
              onRequestSave={requestSaveNewJob}
              onAuthExpired={handleAuthExpired}
            />
          )
        ) : activeTab === 'profile' ? (
          <AutofillProfileView
            profile={profile}
            saving={mutating}
            onRequestSave={requestSaveProfile}
          />
        ) : (
          <ExtensionStudioView sheetMeta={sheetMeta} profile={profile} />
        )}
      </main>

      <ConfirmModal
        open={Boolean(pendingConfirm)}
        title={pendingConfirm?.title || ''}
        description={pendingConfirm?.description || ''}
        confirmLabel={pendingConfirm?.confirmLabel || 'Confirm'}
        tone={pendingConfirm?.tone || 'primary'}
        busy={mutating}
        onConfirm={executeConfirmed}
        onCancel={() => !mutating && setPendingConfirm(null)}
      />
    </div>
  );
}
