import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  EMPTY_AUTOFILL_PROFILE,
  type AutofillProfile,
  type JobRecord,
  type SheetMetadata,
  type SpreadsheetSummary,
} from './types';
import { googleSignIn, initAuth, logout, rememberToken } from './lib/firebaseAuth';
import {
  WorkspaceApiError,
  appendJobRecord,
  appendJobRecords,
  createVaultSpreadsheet,
  deleteJobRecord,
  ensureVaultHeaders,
  fetchAutofillProfile,
  fetchJobRecords,
  fetchSheetMetadata,
  listAppSpreadsheets,
  recordToRow,
  saveAutofillProfile,
  updateJobRecord,
} from './lib/googleSheets';
import {
  analyzeStageRollback,
  applyRollbackCleanup,
  collectUrgentAlerts,
  isLockedExpired,
  validateJobCrossCheck,
  type StageRollbackImpact,
} from './lib/deadlines';
import {
  extractDriveFileId,
  mergeDriveNotes,
  parseDriveLinksFromNotes,
  sanitizeDriveFolderName,
  trashDriveFile,
  uploadJobDocumentToDrive,
} from './lib/googleDrive';
import { SignedOutLanding } from './components/SignedOutLanding';
import { SheetConnector } from './components/SheetConnector';
import { HomeSummaryView } from './components/HomeSummaryView';
import {
  ApplicationsLedger,
  type LedgerFilterKey,
} from './components/ApplicationsLedger';
import {
  ExtractCircularView,
  createEmptyExtractSession,
  createGovJobExtractSession,
  type ExtractSessionState,
} from './components/ExtractCircularView';
import { AutofillProfileView } from './components/AutofillProfileView';
import { ExtensionStudioView } from './components/ExtensionStudioView';
import { GovCircularsView } from './components/GovCircularsView';
import {
  UploadApplicantCopyModal,
  type ApplicantCopySubmission,
} from './components/UploadApplicantCopyModal';
import { ConfirmModal } from './components/ConfirmModal';
import { AiSettingsModal } from './components/AiSettingsModal';
import { aiSettings } from './lib/aiSettings';
import { RollbackGuardModal } from './components/RollbackGuardModal';
import { AppHeader, type WorkspaceTab } from './components/AppHeader';
import { buildTabUrl, parseRouteFromLocation } from './lib/routes';
import { AppFooter } from './components/AppFooter';
import { notify, notifyError } from './lib/notify';

interface PendingConfirmation {
  title: string;
  description: string;
  warnings?: string[];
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
  const [initialRoute] = useState(() => parseRouteFromLocation());
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(() =>
    initialExtractUrl ? 'extract' : initialRoute.tab
  );
  const [extractSession, setExtractSession] = useState<ExtractSessionState>(() =>
    createEmptyExtractSession(initialExtractUrl)
  );
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilterKey>(
    () => initialRoute.ledgerFilter || 'all'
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
  const [uploadCopyModal, setUploadCopyModal] = useState<{
    open: boolean;
    job: JobRecord | null;
  }>({ open: false, job: null });
  const [pendingConfirm, setPendingConfirm] =
    useState<PendingConfirmation | null>(null);
  const [pendingRollback, setPendingRollback] = useState<{
    original: JobRecord;
    updated: JobRecord;
    impact: StageRollbackImpact;
  } | null>(null);
  // Chrome Extension Web-Connect Bridge state
  const [aiSettingsOpen, setAiSettingsOpen] = useState<false | 'menu' | 'required'>(false);
  const [pendingExtId, setPendingExtId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get('ext_connect') !== '1') return null;
    const extId = (params.get('ext_id') || '').trim();
    return /^[a-p]{32}$/.test(extId) ? extId : null;
  });
  const [connectedExtId, setConnectedExtId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const saved = (window.localStorage.getItem('jobvault.extensionId') || '').trim();
      return /^[a-p]{32}$/.test(saved) ? saved : null;
    } catch {
      return null;
    }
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
        'Open this page in Google Chrome with the JobVault extension installed and reloaded (v1.9.2).'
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
        ai: aiSettings(),
        rows: jobs.length > 0 ? jobs.map(recordToRow) : undefined,
      },
      (res: any) => {
        const lastError = chromeApi.runtime?.lastError?.message;
        if (lastError || !res?.ok) {
          setExtConnectState('error');
          setExtConnectError(
            lastError ||
              res?.error ||
              'Could not reach the extension. Make sure you reloaded v1.9.2 in chrome://extensions.'
          );
          return;
        }
        try {
          window.localStorage.setItem('jobvault.extensionId', pendingExtId);
        } catch {
          // ignore storage quota errors
        }
        setConnectedExtId(pendingExtId);
        setExtConnectState('connected');
      }
    );
  };

  // Keep connected Chrome extension automatically in sync with web app token, Sheet, and rows.
  useEffect(() => {
    if (!connectedExtId || !token || !sheetMeta) return;
    const chromeApi = (window as any).chrome;
    if (!chromeApi?.runtime?.sendMessage) return;
    const timer = window.setTimeout(() => {
      try {
        chromeApi.runtime.sendMessage(
          connectedExtId,
          {
            type: 'JOBVAULT_SYNC_ROWS',
            accessToken: token,
            expiresIn: 3500,
            email: user?.email || '',
            spreadsheetId: sheetMeta.spreadsheetId,
            applicationsTabName: sheetMeta.applicationsTabName,
            profileTabName: sheetMeta.profileTabName || 'AutofillProfile',
            ai: aiSettings(),
            rows: jobs.map(recordToRow),
          },
          () => {
            // Silently ignore if extension was unloaded or reloaded.
            void chromeApi.runtime?.lastError;
          }
        );
      } catch {
        // ignore if extension bridge is unavailable
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [connectedExtId, token, user?.email, sheetMeta, jobs]);

  // Popup notification (see src/lib/notify.tsx)
  const showFeedback = useCallback(
    (message: string, tone: 'ok' | 'error' = 'ok') =>
      tone === 'error' ? notify('error', 'Action not completed', message) : notify('success', message),
    []
  );

  const handleAuthExpired = useCallback(() => {
    rememberToken(null);
    setToken(null);
    setUser(null);
    setNeedsAuth(true);
    setAuthNotice(
      'Your Google session expired. Please sign in again to continue.'
    );
    notify('warning', 'Session expired', 'Your Google session expired. Please sign in again to continue.');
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
        notifyError(err, 'Could not load your applications', 'Could not load data from Google Sheets.');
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
              notifyError(createErr, 'Could not create your Google Sheet', 'Could not automatically create your personal Google Sheet.');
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
        notifyError(err, 'Could not list your spreadsheets', 'Could not list your Google Drive spreadsheets.');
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
      const msg =
        err?.code === 'auth/popup-closed-by-user' || err?.code === 'auth/cancelled-popup-request'
          ? 'The sign-in window was closed before finishing. Click "Sign in" and complete the Google login.'
          : err?.code === 'auth/popup-blocked'
            ? 'Your browser blocked the Google sign-in pop-up. Allow pop-ups for this site and try again.'
            : err?.code === 'auth/unauthorized-domain'
              ? 'This domain is not authorized in Firebase. Add it under Firebase > Authentication > Settings > Authorized domains.'
              : err?.message ||
                'Sign-in was cancelled or blocked. Please allow pop-ups and try again.';
      setAuthNotice(msg);
      notify('error', 'Google sign-in failed', msg);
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
    setExtractSession(createEmptyExtractSession(''));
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
      notifyError(err, 'Could not create spreadsheet', 'Could not create spreadsheet.');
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
      notifyError(err, 'Could not open that spreadsheet', 'Check that you have access to it and the link/ID is correct.');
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
      notifyError(err, 'Google Sheets update failed', 'Your change was not saved. Please try again.');
      setPendingConfirm(null);
    } finally {
      setMutating(false);
    }
  };

  const executeRollback = async () => {
    if (!pendingRollback || !token || !sheetMeta) return;
    const { original, updated, impact } = pendingRollback;
    setMutating(true);
    try {
      const trashedLabels: string[] = [];
      const failedLabels: string[] = [];
      for (const doc of impact.docsToTrash) {
        const fileId = extractDriveFileId(doc.url);
        if (!fileId) {
          trashedLabels.push(doc.label);
          continue;
        }
        const ok = await trashDriveFile(token, fileId);
        if (ok) trashedLabels.push(doc.label);
        else failedLabels.push(doc.label);
      }

      const cleanedJob = applyRollbackCleanup(
        {
          ...updated,
          // Keep original notes as base for stripping so manual edits don't lose Drive links before cleanup
          notes: updated.notes || original.notes,
        },
        impact,
        trashedLabels
      );

      await updateJobRecord(token, sheetMeta, cleanedJob);
      const rows = await fetchJobRecords(token, sheetMeta);
      setJobs(rows);
      setPendingRollback(null);

      if (failedLabels.length > 0) {
        notify(
          'warning',
          'Rolled back — check Google Drive',
          `Status reverted to "${impact.toStatus}", but could not move ${failedLabels.join(', ')} to Trash automatically. Please remove it in Google Drive if needed.`
        );
      } else {
        showFeedback(
          trashedLabels.length > 0
            ? `Rolled back "${cleanedJob.postName}" to ${impact.toStatus} and moved ${trashedLabels.join(', ')} to Drive Trash.`
            : `Rolled back "${cleanedJob.postName}" to ${impact.toStatus}.`
        );
      }
    } catch (err: any) {
      if (err instanceof WorkspaceApiError && err.status === 401) {
        setPendingRollback(null);
        handleAuthExpired();
        return;
      }
      notifyError(err, 'Rollback failed', 'Could not complete the rollback. Please try again.');
      setPendingRollback(null);
    } finally {
      setMutating(false);
    }
  };

  const markExtractedPostsSaved = useCallback((indices: number[]) => {
    if (!indices.length) return;
    setExtractSession((prev) => ({
      ...prev,
      savedPostIndices: Array.from(new Set([...prev.savedPostIndices, ...indices])).sort(
        (a, b) => a - b
      ),
      checkedPostIndices: prev.checkedPostIndices.filter((i) => !indices.includes(i)),
    }));
  }, []);

  const requestSaveNewJob = (record: JobRecord, sourcePostIdx?: number) => {
    if (!token || !sheetMeta) return;
    const check = validateJobCrossCheck(record, jobs);
    if (check.errors.length > 0) {
      notify('error', 'Cannot save application', check.errors[0]);
      return;
    }
    const stayOnExtract =
      sourcePostIdx !== undefined && extractSession.posts.length > 1;
    setPendingConfirm({
      title: 'Add application to Google Sheet?',
      description: `Append "${record.postName}"${
        record.organization ? ` (${record.organization})` : ''
      } to the "${sheetMeta.applicationsTabName}" tab of "${sheetMeta.title}".`,
      warnings: check.warnings,
      confirmLabel: 'Save row',
      tone: 'primary',
      action: async () => {
        await appendJobRecord(token, sheetMeta, record);
        const rows = await fetchJobRecords(token, sheetMeta);
        setJobs(rows);
        if (sourcePostIdx !== undefined) {
          markExtractedPostsSaved([sourcePostIdx]);
        }
        if (stayOnExtract) {
          showFeedback(
            `Saved "${record.postName}" to Google Sheets. Other extracted positions are still ready.`
          );
        } else {
          setActiveTab('ledger');
          showFeedback(`Saved "${record.postName}" to Google Sheets.`);
        }
      },
    });
  };

  const requestSaveJobsBatch = (
    records: JobRecord[],
    sourcePostIndices: number[]
  ) => {
    if (!token || !sheetMeta || !records.length) return;
    const batchWarnings: string[] = [];
    for (const r of records) {
      const check = validateJobCrossCheck(r, jobs);
      if (check.errors.length > 0) {
        notify('error', 'Cannot save batch', check.errors[0]);
        return;
      }
      batchWarnings.push(...check.warnings);
    }
    const previewNames = records
      .slice(0, 4)
      .map((r) => `"${r.postName}"`)
      .join(', ');
    const moreText = records.length > 4 ? ` and ${records.length - 4} more` : '';
    setPendingConfirm({
      title: `Add ${records.length} application${records.length > 1 ? 's' : ''} to Google Sheet?`,
      description: `Append ${previewNames}${moreText} to the "${sheetMeta.applicationsTabName}" tab of "${sheetMeta.title}".`,
      warnings: batchWarnings,
      confirmLabel: `Save ${records.length} row${records.length > 1 ? 's' : ''}`,
      tone: 'primary',
      action: async () => {
        await appendJobRecords(token, sheetMeta, records);
        const rows = await fetchJobRecords(token, sheetMeta);
        setJobs(rows);
        markExtractedPostsSaved(sourcePostIndices);
        showFeedback(
          `Saved ${records.length} job${records.length > 1 ? 's' : ''} to Google Sheets.`
        );
      },
    });
  };

  const requestUpdateJob = (updated: JobRecord) => {
    if (!token || !sheetMeta) return;
    const existing = jobs.find(
      (j) => j.id === updated.id && j.rowNumber === updated.rowNumber
    );
    if (existing && isLockedExpired(existing)) {
      const statusOrPayChanged =
        updated.status !== existing.status ||
        updated.paymentStatus !== existing.paymentStatus ||
        updated.appliedAt.trim() !== existing.appliedAt.trim() ||
        updated.paymentRef.trim() !== existing.paymentRef.trim() ||
        updated.userId.trim() !== existing.userId.trim() ||
        updated.password.trim() !== existing.password.trim();
      if (statusOrPayChanged) {
        showFeedback(
          'This application expired before applying, so status and payment updates are locked. You can still fix job details like salary, grade, or deadline.',
          'error'
        );
        return;
      }
    }

    const check =
      existing && isLockedExpired(existing)
        ? { errors: [] as string[], warnings: [] as string[] }
        : validateJobCrossCheck(updated, jobs, { previous: existing || null });
    if (check.errors.length > 0) {
      notify('error', 'Cannot update row', check.errors[0]);
      return;
    }

    const rollbackImpact =
      existing && !isLockedExpired(existing)
        ? analyzeStageRollback(existing, updated.status)
        : null;
    if (rollbackImpact && existing) {
      setPendingRollback({
        original: existing,
        updated,
        impact: rollbackImpact,
      });
      return;
    }

    const summaryParts: string[] = [];
    if (existing) {
      if (updated.postName !== existing.postName) summaryParts.push(`Post: ${updated.postName}`);
      if (updated.grade !== existing.grade) summaryParts.push(`Grade: ${updated.grade || '—'}`);
      if (updated.salary !== existing.salary) summaryParts.push(`Salary: ${updated.salary || '—'}`);
      if (updated.vacancies !== existing.vacancies) summaryParts.push(`Vacancies: ${updated.vacancies || '—'}`);
      if (updated.startDate !== existing.startDate) summaryParts.push(`Start: ${updated.startDate || '—'}`);
      if (updated.endDate !== existing.endDate) summaryParts.push(`Deadline: ${updated.endDate || '—'}`);
      if (updated.applicationFee !== existing.applicationFee) summaryParts.push(`Fee: ${updated.applicationFee || '—'}`);
      if (updated.status !== existing.status) summaryParts.push(`Status: ${updated.status}`);
      if (updated.paymentStatus !== existing.paymentStatus) summaryParts.push(`Payment: ${updated.paymentStatus}`);
      if (updated.userId !== existing.userId && updated.userId) summaryParts.push(`User ID: ${updated.userId}`);
    }
    const detailsText =
      summaryParts.length > 0
        ? summaryParts.slice(0, 5).join(', ') + (summaryParts.length > 5 ? ', …' : '')
        : `Status: ${updated.status}, Payment: ${updated.paymentStatus}${
            updated.userId ? `, User ID: ${updated.userId}` : ''
          }`;

    setPendingConfirm({
      title: 'Save application changes?',
      description: `Save changes to "${updated.postName}" (${detailsText}) in "${sheetMeta.title}".`,
      warnings: check.warnings,
      confirmLabel: 'Save changes',
      tone: 'primary',
      action: async () => {
        await updateJobRecord(token, sheetMeta, updated);
        const rows = await fetchJobRecords(token, sheetMeta);
        setJobs(rows);
        showFeedback(`Saved changes for "${updated.postName}".`);
      },
    });
  };

  const requestDeleteJob = (job: JobRecord) => {
    if (!token || !sheetMeta || !job.rowNumber) return;
    setPendingConfirm({
      title: 'Delete application?',
      description: `Permanently delete "${job.postName}"${
        job.organization ? ` (${job.organization})` : ''
      } from "${sheetMeta.title}". This cannot be undone.`,
      confirmLabel: 'Delete application',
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

  const requestUploadApplicantCopy = (submission: ApplicantCopySubmission) => {
    if (!token || !sheetMeta) return;
    if (isLockedExpired(submission.job)) {
      showFeedback(
        'This application expired before applying, so status updates are locked.',
        'error'
      );
      return;
    }

    const nextPassword =
      submission.password !== undefined ? submission.password : submission.job.password;
    const uploadCheck = validateJobCrossCheck(
      {
        ...submission.job,
        status: submission.nextStatus,
        paymentStatus: submission.nextPaymentStatus,
        userId: submission.userId || submission.job.userId,
        password: nextPassword,
        appliedAt: submission.appliedAt || submission.job.appliedAt,
      },
      jobs,
      { previous: submission.job, extractedDoc: submission.extracted }
    );
    if (uploadCheck.errors.length > 0) {
      notify('error', 'Cross-check failed', uploadCheck.errors[0]);
      return;
    }

    const folderTitle = [submission.job.organization, submission.job.postName]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' - ');
    const existingFolderUrl = parseDriveLinksFromNotes(submission.job.notes).find(
      (l) => l.kind === 'folder'
    )?.url;
    const folderName = sanitizeDriveFolderName(folderTitle);
    const noteLabel =
      submission.documentType === 'admit_card'
        ? 'Admit Card'
        : submission.documentType === 'applicant_paid'
          ? 'Applicant Copy (Paid)'
          : submission.documentType === 'applicant_unpaid'
            ? 'Applicant Copy (Unpaid)'
            : 'Application Document';

    const details: string[] = [];
    if (submission.replaceExistingUrl) {
      details.push(`replaces existing ${noteLabel} (old file moves to Drive Trash)`);
    }
    if (
      submission.correctedFromUserId &&
      submission.userId &&
      submission.correctedFromUserId !== submission.userId
    ) {
      details.push(`corrects User ID ${submission.correctedFromUserId} → ${submission.userId}`);
    } else if (submission.userId) {
      details.push(`User ID: ${submission.userId}`);
    }
    if (submission.password?.trim() && submission.password.trim() !== submission.job.password.trim()) {
      details.push('Password / Key updated');
    }

    setPendingConfirm({
      title: submission.replaceExistingUrl
        ? `Replace existing ${noteLabel} in Drive?`
        : 'Save PDF to Google Drive & update status?',
      description: `Upload "${submission.desiredFileName}" into ${
        existingFolderUrl ? "this job's existing Drive folder" : `"JobVault Documents / ${folderName}"`
      } in your Google Drive, and update "${submission.job.postName}" to "${submission.nextStatus}" (Payment: ${submission.nextPaymentStatus}${
        details.length ? ` · ${details.join(' · ')}` : ''
      }) inside "${sheetMeta.title}".`,
      warnings: uploadCheck.warnings,
      confirmLabel: submission.replaceExistingUrl ? 'Replace & Update' : 'Upload & Update',
      tone: 'primary',
      action: async () => {
        const uploaded = await uploadJobDocumentToDrive(
          token,
          folderTitle,
          submission.file,
          submission.desiredFileName,
          existingFolderUrl
        );

        let replacedOld = false;
        if (submission.replaceExistingUrl) {
          const oldId = extractDriveFileId(submission.replaceExistingUrl);
          if (oldId && oldId !== uploaded.fileId) {
            replacedOld = await trashDriveFile(token, oldId);
          }
        }

        const noteUpdates: Array<{ prefix: string; value: string }> = [
          { prefix: 'Drive Folder', value: uploaded.folderUrl },
          { prefix: noteLabel, value: uploaded.fileUrl },
        ];
        if (submission.feeDeadline && submission.documentType === 'applicant_unpaid') {
          noteUpdates.push({ prefix: 'Fee Deadline', value: submission.feeDeadline });
        }
        if (submission.paymentInstruction && submission.documentType === 'applicant_unpaid') {
          noteUpdates.push({ prefix: 'Payment SMS', value: submission.paymentInstruction });
        }
        if (submission.examDateHint && submission.documentType === 'admit_card') {
          noteUpdates.push({ prefix: 'Exam Info', value: submission.examDateHint });
        }
        if (
          submission.correctedFromUserId &&
          submission.userId &&
          submission.correctedFromUserId !== submission.userId
        ) {
          noteUpdates.push({
            prefix: 'User ID Corrected',
            value: `${submission.correctedFromUserId} -> ${submission.userId}`,
          });
        }

        const updatedJob: JobRecord = {
          ...submission.job,
          status: submission.nextStatus,
          paymentStatus: submission.nextPaymentStatus,
          userId: submission.userId || submission.job.userId,
          password:
            submission.password !== undefined && submission.password.trim()
              ? submission.password.trim()
              : submission.job.password,
          appliedAt: submission.appliedAt || submission.job.appliedAt,
          notes: mergeDriveNotes(submission.job.notes, noteUpdates),
          updatedAt: new Date().toISOString(),
        };

        try {
          await updateJobRecord(token, sheetMeta, updatedJob);
        } catch (sheetErr: any) {
          if (sheetErr instanceof WorkspaceApiError && sheetErr.status === 401) throw sheetErr;
          notify(
            'warning',
            'Uploaded, but the sheet was not updated',
            `"${uploaded.fileName}" is saved in Drive folder "${uploaded.folderName}", but the status in Google Sheets could not be updated (${sheetErr?.message || 'unknown error'}). Update the status manually.`
          );
          setUploadCopyModal({ open: false, job: null });
          return;
        }
        const rows = await fetchJobRecords(token, sheetMeta);
        setJobs(rows);
        setUploadCopyModal({ open: false, job: null });
        showFeedback(
          replacedOld
            ? `Replaced old ${noteLabel} (moved to Drive Trash) with "${uploaded.fileName}" and updated status to ${submission.nextStatus}.`
            : submission.correctedFromUserId &&
                submission.userId &&
                submission.correctedFromUserId !== submission.userId
              ? `Saved "${uploaded.fileName}" and corrected User ID (${submission.correctedFromUserId} → ${submission.userId}).`
              : `Saved "${uploaded.fileName}" to Drive folder "${uploaded.folderName}" and upgraded status to ${submission.nextStatus}.`
        );
      },
    });
  };

  const [urgentTick, setUrgentTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setUrgentTick((n) => n + 1), 30000);
    return () => window.clearInterval(id);
  }, []);
  const urgentCount = useMemo(() => collectUrgentAlerts(jobs).length, [jobs, urgentTick]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    const targetUrl =
      activeTab === 'govjobs'
        ? currentUrl.match(/^\/(?:gov-jobs|gov_jobs|govjobs)(?:\/|$)/i)
          ? currentUrl.replace(/^\/(?:gov_jobs|govjobs)/i, '/gov-jobs')
          : '/gov-jobs'
        : buildTabUrl(activeTab, ledgerFilter, window.location.search);

    if (currentUrl !== targetUrl || !window.history.state?.jvTab) {
      window.history.replaceState(
        { ...(window.history.state || {}), jvTab: activeTab, jvLedgerFilter: ledgerFilter },
        '',
        targetUrl
      );
    }

    const onPopState = (event: PopStateEvent) => {
      const parsed = parseRouteFromLocation();
      const stateTab = event.state?.jvTab as WorkspaceTab | undefined;
      const nextTab = parsed.tab || stateTab;
      if (nextTab) {
        setActiveTab(nextTab);
        if (nextTab === 'ledger') {
          const nextFilter =
            parsed.ledgerFilter || (event.state?.jvLedgerFilter as LedgerFilterKey) || 'all';
          setLedgerFilter(nextFilter);
        }
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
    // Intentionally attach once on mount; URL and popstate drive updates thereafter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleNavigate = (tab: WorkspaceTab, nextFilter?: LedgerFilterKey) => {
    const effectiveFilter = tab === 'ledger' ? nextFilter || 'all' : ledgerFilter;
    if (tab === 'ledger') {
      setLedgerFilter(effectiveFilter);
    }
    setActiveTab(tab);
    if (typeof window !== 'undefined') {
      const targetUrl = buildTabUrl(tab, effectiveFilter, window.location.search);
      const currentUrl = `${window.location.pathname}${window.location.search}`;
      if (currentUrl !== targetUrl || window.history.state?.jvTab !== tab) {
        window.history.pushState(
          { jvTab: tab, jvLedgerFilter: effectiveFilter },
          '',
          targetUrl
        );
      }
    }
  };

  if (isCheckingAuth) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4">
        <span className="relative flex h-14 w-14 items-center justify-center">
          <span className="absolute inset-0 animate-spin rounded-2xl border-4 border-teal-200 border-t-teal-600" />
          <span className="h-6 w-6 rounded-lg bg-gradient-to-br from-teal-500 to-indigo-500" />
        </span>
        <p className="text-sm font-medium text-slate-600">Checking Google session...</p>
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
    <div className="flex min-h-screen flex-col text-slate-900">
      <AppHeader
        activeTab={activeTab}
        onSelectTab={(tab) => handleNavigate(tab)}
        user={user}
        sheetMeta={sheetMeta}
        urgentCount={urgentCount}
        syncing={jobsLoading}
        onSyncSheet={() => token && sheetMeta && loadWorkspaceData(token, sheetMeta)}
        onSwitchSheet={() => {
          setSheetMeta(null);
          if (token) loadSheetList(token, false);
        }}
        onOpenAiSettings={() => setAiSettingsOpen('menu')}
        onSignOut={handleSignOut}
      />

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

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-7 sm:px-6 sm:py-8">
        <div key={sheetMeta ? activeTab : 'connect'} className={activeTab === 'extract' && sheetMeta ? '' : 'jv-screen'}>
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
            onNavigate={handleNavigate}
          />
        ) : activeTab === 'govjobs' ? (
          token ? (
            <GovCircularsView
              token={token}
              jobs={jobs}
              onAuthExpired={handleAuthExpired}
              onStudyCircular={(job) => {
                setExtractSession(createGovJobExtractSession(job));
                handleNavigate('extract');
              }}
            />
          ) : null
        ) : activeTab === 'ledger' ? (
          <ApplicationsLedger
            jobs={jobs}
            loading={jobsLoading}
            error={jobsError}
            initialFilter={ledgerFilter}
            onRefresh={() => token && loadWorkspaceData(token, sheetMeta)}
            onOpenExtract={() => handleNavigate('extract')}
            onOpenUploadCopy={(job) =>
              setUploadCopyModal({ open: true, job: job || null })
            }
            onRequestUpdate={requestUpdateJob}
            onRequestDelete={requestDeleteJob}
          />
        ) : activeTab === 'extract' ? null : activeTab === 'profile' ? (
          <AutofillProfileView
            profile={profile}
            saving={mutating}
            onRequestSave={requestSaveProfile}
          />
        ) : (
          <ExtensionStudioView sheetMeta={sheetMeta} profile={profile} />
        )}
        </div>

        {/* Kept mounted (only hidden) so a running extraction, its progress and the PDF preview survive tab switches */}
        {sheetMeta && token && (
          <div className={activeTab === 'extract' ? 'jv-screen' : 'hidden'}>
            <ExtractCircularView
              token={token}
              saving={mutating}
              session={extractSession}
              onSessionChange={setExtractSession}
              onRequestSave={requestSaveNewJob}
              onRequestSaveBatch={requestSaveJobsBatch}
              onViewLedger={() => handleNavigate('ledger')}
              onAuthExpired={handleAuthExpired}
              onNeedAiSettings={() => setAiSettingsOpen('required')}
            />
          </div>
        )}
      </main>

      <AppFooter />

      {token && (
        <UploadApplicantCopyModal
          open={uploadCopyModal.open}
          token={token}
          jobs={jobs}
          initialJob={uploadCopyModal.job}
          busy={mutating}
          onClose={() => !mutating && setUploadCopyModal({ open: false, job: null })}
          onAuthExpired={handleAuthExpired}
          onNeedAiSettings={() => setAiSettingsOpen('required')}
          onSubmit={requestUploadApplicantCopy}
        />
      )}

      {aiSettingsOpen && (
        <AiSettingsModal required={aiSettingsOpen === 'required'} onClose={() => setAiSettingsOpen(false)} />
      )}

      <ConfirmModal
        open={Boolean(pendingConfirm)}
        title={pendingConfirm?.title || ''}
        description={pendingConfirm?.description || ''}
        warnings={pendingConfirm?.warnings}
        confirmLabel={pendingConfirm?.confirmLabel || 'Confirm'}
        tone={pendingConfirm?.tone || 'primary'}
        busy={mutating}
        onConfirm={executeConfirmed}
        onCancel={() => !mutating && setPendingConfirm(null)}
      />

      <RollbackGuardModal
        open={Boolean(pendingRollback)}
        job={pendingRollback?.original || null}
        impact={pendingRollback?.impact || null}
        busy={mutating}
        onConfirm={executeRollback}
        onCancel={() => !mutating && setPendingRollback(null)}
      />
    </div>
  );
}
