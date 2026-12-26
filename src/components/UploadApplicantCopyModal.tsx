import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ExternalLink,
  FileCheck2,
  FileUp,
  FolderPlus,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  ApplicantDocumentType,
  ApplicationStatus,
  ExtractedApplicantCopy,
  JobRecord,
  PaymentStatus,
} from '../types';
import {
  getEffectiveStatus,
  isLockedExpired,
  isPaidOrBeyondStage,
  normalizePasswordValue,
  validateJobCrossCheck,
} from '../lib/deadlines';
import {
  findStoredDocForType,
  parseDriveLinksFromNotes,
  sanitizeDriveFileName,
  sanitizeDriveFolderName,
} from '../lib/googleDrive';
import { notify, notifyError } from '../lib/notify';
import { aiSettings } from '../lib/aiSettings';
import {
  formatPaymentInstructionForDisplay,
  formatPaymentInstructionForStorage,
  parsePaymentMethodFromNotes,
} from '../lib/paymentMethods';

export interface ApplicantCopySubmission {
  job: JobRecord;
  file: File;
  documentType: ApplicantDocumentType;
  desiredFileName: string;
  nextStatus: ApplicationStatus;
  nextPaymentStatus: PaymentStatus;
  userId: string;
  password?: string;
  appliedAt: string;
  feeDeadline: string;
  paymentInstruction: string;
  examDateHint: string;
  extracted?: ExtractedApplicantCopy | null;
  replaceExistingUrl?: string;
  correctedFromUserId?: string;
}

interface UploadApplicantCopyModalProps {
  open: boolean;
  token: string;
  jobs: JobRecord[];
  initialJob?: JobRecord | null;
  busy: boolean;
  onClose: () => void;
  onAuthExpired: () => void;
  onNeedAiSettings: () => void;
  onSubmit: (submission: ApplicantCopySubmission) => void;
}

type PostMatchLevel = 'match' | 'partial' | 'mismatch' | 'unknown';
type DuplicateAction = 'undecided' | 'replace';

const MATCH_STOP_WORDS = new Set([
  'of', 'the', 'and', 'for', 'in', 'to', 'on', 'at', 'by', 'or', 'a', 'an', 'cum', 'cam',
  'ও', 'এবং', 'অব', 'কাম', 'এর', 'সহ',
]);

function getJobKey(job: JobRecord): string {
  return `${job.id}::${job.rowNumber ?? ''}`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.includes(',') ? result.split(',')[1] : result);
    };
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

function normText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\[\]().,:;/_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function meaningfulTokens(s: string): string[] {
  return normText(s)
    .split(' ')
    .filter((t) => t.length >= 2 && !MATCH_STOP_WORDS.has(t));
}

function computePostNameMatch(
  extracted: ExtractedApplicantCopy | null,
  jobPostName: string
): { score: number; level: PostMatchLevel; bestPdfLabel: string } {
  const jobPost = normText(jobPostName);
  const candidates = extracted
    ? [extracted.postName, extracted.postNameEnglish, extracted.postNameBangla]
        .map((raw) => ({ raw: raw.trim(), norm: normText(raw) }))
        .filter((item) => item.norm.length > 0)
    : [];

  if (!candidates.length || !jobPost) {
    return { score: 0, level: 'unknown', bestPdfLabel: candidates[0]?.raw || '' };
  }

  const jobTokens = meaningfulTokens(jobPostName);
  let bestScore = 0;
  let bestPdfLabel = candidates[0].raw;

  for (const item of candidates) {
    let candidateScore = 0;
    if (jobPost === item.norm) {
      candidateScore = 100;
    } else if (
      Math.min(jobPost.length, item.norm.length) >= 4 &&
      (jobPost.includes(item.norm) || item.norm.includes(jobPost))
    ) {
      const ratio =
        Math.min(jobPost.length, item.norm.length) /
        Math.max(jobPost.length, item.norm.length);
      candidateScore = ratio >= 0.6 ? 80 : 65;
    } else {
      const pdfTokens = meaningfulTokens(item.raw);
      if (pdfTokens.length > 0 && jobTokens.length > 0) {
        const jobSet = new Set(jobTokens);
        const hits = pdfTokens.filter((t) => jobSet.has(t)).length;
        if (hits > 0) {
          const recall = hits / pdfTokens.length;
          const precision = hits / jobTokens.length;
          candidateScore = Math.round(((recall + precision) / 2) * 58);
        }
      }
    }

    if (candidateScore > bestScore) {
      bestScore = candidateScore;
      bestPdfLabel = item.raw;
    }
  }

  const level: PostMatchLevel =
    bestScore >= 65 ? 'match' : bestScore >= 35 ? 'partial' : 'mismatch';

  return { score: bestScore, level, bestPdfLabel };
}

function findBestMatchingJob(
  jobs: JobRecord[],
  extracted: ExtractedApplicantCopy
): JobRecord | null {
  const candidates = jobs.filter((j) => !isLockedExpired(j));
  if (!candidates.length) return null;

  const targetUid = extracted.userId.trim().toUpperCase();
  const extOrg = normText(extracted.organization);

  let bestJob: JobRecord | null = null;
  let bestScore = 0;

  for (const job of candidates) {
    let score = 0;
    const jobOrg = normText(job.organization);
    const effStatus = getEffectiveStatus(job);
    const uidMatched = Boolean(
      targetUid && job.userId.trim() && job.userId.trim().toUpperCase() === targetUid
    );
    const nameMatch = computePostNameMatch(extracted, job.postName);

    // Never auto-match solely on organization or status without real identity evidence
    if (!uidMatched && nameMatch.score < 35) continue;

    if (uidMatched) score += 200;
    // Add best post-name score exactly once (no double-counting across Bangla/English fields)
    score += nameMatch.score;

    if (
      extOrg &&
      jobOrg &&
      Math.min(extOrg.length, jobOrg.length) >= 4 &&
      (jobOrg.includes(extOrg) || extOrg.includes(jobOrg))
    ) {
      score += 25;
    }

    if (extracted.documentType === 'applicant_unpaid' && effStatus === 'Studying') {
      score += 15;
    } else if (
      extracted.documentType === 'applicant_paid' &&
      effStatus === 'Applied - Payment Pending'
    ) {
      score += 15;
    } else if (
      extracted.documentType === 'admit_card' &&
      (effStatus === 'Paid & Confirmed' || effStatus === 'Applied - Payment Pending')
    ) {
      score += 15;
    }

    if (score > bestScore) {
      bestScore = score;
      bestJob = job;
    }
  }

  return bestJob;
}

function getFileExtension(file: File): string {
  const fromName = file.name.split('.').pop()?.toLowerCase();
  if (fromName && /^[a-z0-9]{2,5}$/.test(fromName)) return fromName;
  if (file.type === 'image/png') return 'png';
  if (file.type === 'image/jpeg') return 'jpg';
  if (file.type === 'image/webp') return 'webp';
  return 'pdf';
}

function buildDesiredFileName(
  docType: ApplicantDocumentType,
  userId: string,
  file: File
): string {
  const ext = getFileExtension(file);
  const tag = userId.trim() ? `_${userId.trim().toUpperCase()}` : '';
  if (docType === 'applicant_unpaid') {
    return sanitizeDriveFileName(`Applicant_Copy_UNPAID${tag}.${ext}`);
  }
  if (docType === 'applicant_paid') {
    return sanitizeDriveFileName(`Applicant_Copy_PAID${tag}.${ext}`);
  }
  if (docType === 'admit_card') {
    return sanitizeDriveFileName(`Admit_Card${tag}.${ext}`);
  }
  return sanitizeDriveFileName(file.name);
}

function suggestStage(
  docType: ApplicantDocumentType,
  currentJob: JobRecord | null
): { status: ApplicationStatus; paymentStatus: PaymentStatus } {
  const currStatus = currentJob ? getEffectiveStatus(currentJob) : 'Studying';
  const currPayment = currentJob?.paymentStatus || 'Unpaid';

  if (docType === 'admit_card') {
    return { status: 'Admit Card Ready', paymentStatus: 'Paid' };
  }
  if (docType === 'applicant_paid') {
    return {
      status: currStatus === 'Admit Card Ready' ? 'Admit Card Ready' : 'Paid & Confirmed',
      paymentStatus: 'Paid',
    };
  }
  if (docType === 'applicant_unpaid') {
    if (
      currStatus === 'Paid & Confirmed' ||
      currStatus === 'Admit Card Ready' ||
      currStatus === 'Exam Done'
    ) {
      return { status: currStatus, paymentStatus: currPayment };
    }
    return { status: 'Applied - Payment Pending', paymentStatus: 'Pending' };
  }
  return {
    status: currStatus === 'Studying' ? 'Applied - Payment Pending' : currStatus,
    paymentStatus: currPayment === 'Unpaid' ? 'Pending' : currPayment,
  };
}

function docTypeBadge(docType: ApplicantDocumentType): { label: string; className: string } {
  switch (docType) {
    case 'applicant_unpaid':
      return { label: "Applicant's Copy [UNPAID]", className: 'border-amber-200 bg-amber-50 text-amber-900' };
    case 'applicant_paid':
      return { label: "Applicant's Copy [PAID]", className: 'border-emerald-200 bg-emerald-50 text-emerald-900' };
    case 'admit_card':
      return { label: 'Admit Card', className: 'border-teal-200 bg-teal-50 text-teal-900' };
    default:
      return { label: 'Application Document', className: 'border-slate-200 bg-slate-100 text-slate-800' };
  }
}

export function UploadApplicantCopyModal({
  open,
  token,
  jobs,
  initialJob = null,
  busy,
  onClose,
  onAuthExpired,
  onNeedAiSettings,
  onSubmit,
}: UploadApplicantCopyModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extracted, setExtracted] = useState<ExtractedApplicantCopy | null>(null);
  const [selectedJobKey, setSelectedJobKey] = useState<string>('');
  const [autoMatchedKey, setAutoMatchedKey] = useState<string>('');
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [appliedAt, setAppliedAt] = useState('');
  const [feeDeadline, setFeeDeadline] = useState('');
  const [paymentInstruction, setPaymentInstruction] = useState('');
  const [docType, setDocType] = useState<ApplicantDocumentType>('applicant_unpaid');
  const [nextStatus, setNextStatus] = useState<ApplicationStatus>('Applied - Payment Pending');
  const [nextPaymentStatus, setNextPaymentStatus] = useState<PaymentStatus>('Pending');
  const [duplicateAction, setDuplicateAction] = useState<DuplicateAction>('undecided');
  const [mismatchOverride, setMismatchOverride] = useState(false);
  const [userIdChoice, setUserIdChoice] = useState<'pdf' | 'ledger'>('pdf');

  const selectableJobs = useMemo(
    () => jobs.filter((j) => !isLockedExpired(j)),
    [jobs]
  );

  useEffect(() => {
    if (!open) return;
    const existingPayment = initialJob ? parsePaymentMethodFromNotes(initialJob.notes) : null;
    setSelectedFile(null);
    setReading(false);
    setError(null);
    setExtracted(null);
    setUserId(initialJob?.userId || '');
    setPassword(initialJob?.password || '');
    setAppliedAt(initialJob?.appliedAt || '');
    setFeeDeadline(existingPayment?.feeDeadline || '');
    setPaymentInstruction(
      existingPayment?.rawInstructions
        ? formatPaymentInstructionForDisplay(existingPayment.rawInstructions)
        : ''
    );
    setDocType('applicant_unpaid');
    setSelectedJobKey(initialJob ? getJobKey(initialJob) : '');
    setAutoMatchedKey('');
    setDuplicateAction('undecided');
    setMismatchOverride(false);
    setUserIdChoice('pdf');
    const initialStage = suggestStage('applicant_unpaid', initialJob || null);
    setNextStatus(initialStage.status);
    setNextPaymentStatus(initialStage.paymentStatus);
  }, [open, initialJob]);

  if (!open) return null;

  const matchedJob = selectableJobs.find((j) => getJobKey(j) === selectedJobKey) || null;
  const bestSuggestedJob = extracted ? findBestMatchingJob(selectableJobs, extracted) : null;
  const storedLinks = matchedJob ? parseDriveLinksFromNotes(matchedJob.notes) : [];
  const existingDocForType = matchedJob ? findStoredDocForType(matchedJob.notes, docType) : null;

  const postMatchInfo = matchedJob
    ? computePostNameMatch(extracted, matchedJob.postName)
    : { score: 0, level: 'unknown' as PostMatchLevel, bestPdfLabel: extracted?.postName || '' };
  const isPostMismatch = postMatchInfo.level === 'mismatch';
  const isSamePost = postMatchInfo.level === 'match' || postMatchInfo.level === 'partial';

  const normalizedUid = userId.trim().toUpperCase();
  const extractedUid = (extracted?.userId || '').trim().toUpperCase();
  const existingRowUid = matchedJob ? matchedJob.userId.trim().toUpperCase() : '';
  const hasUserIdCorrectionOpportunity = Boolean(
    matchedJob && isSamePost && existingRowUid && extractedUid && existingRowUid !== extractedUid
  );
  const isCorrectingUserId = Boolean(
    hasUserIdCorrectionOpportunity &&
      userIdChoice === 'pdf' &&
      normalizedUid &&
      normalizedUid !== existingRowUid
  );

  const isNeedsSetupTarget = nextStatus === 'Past Deadline - Needs Setup';
  const normalizedPwdInput = normalizePasswordValue(password);
  const effectiveNextStatus: ApplicationStatus =
    isNeedsSetupTarget && normalizedPwdInput ? 'Paid & Confirmed' : nextStatus;
  const effectiveNextPayment: PaymentStatus =
    isNeedsSetupTarget && normalizedPwdInput ? 'Paid' : nextPaymentStatus;
  const isPaidUploadStage = isPaidOrBeyondStage(nextStatus, nextPaymentStatus);
  const showPasswordField = isPaidUploadStage || isNeedsSetupTarget;
  const effectivePassword = showPasswordField ? password : matchedJob?.password || password;
  const missingPaidPassword = isPaidUploadStage && !normalizedPwdInput;

  const crossCheck = matchedJob
    ? validateJobCrossCheck(
        {
          ...matchedJob,
          status: effectiveNextStatus,
          paymentStatus: effectiveNextPayment,
          userId,
          password: effectivePassword,
          appliedAt,
        },
        jobs,
        { previous: matchedJob, extractedDoc: extracted }
      )
    : { errors: [] as string[], warnings: [] as string[] };

  const timestampMs = appliedAt.trim() ? new Date(appliedAt.trim()).getTime() : NaN;
  const timestampInvalid = Boolean(appliedAt.trim() && Number.isNaN(timestampMs));
  const hasHigherStageDoc = Boolean(
    docType === 'applicant_unpaid' &&
      storedLinks.some((l) => l.kind === 'paid' || l.kind === 'admit')
  );
  const studyingJumpNotice = Boolean(
    matchedJob &&
      getEffectiveStatus(matchedJob) === 'Studying' &&
      (docType === 'applicant_paid' || docType === 'admit_card')
  );

  const targetFolderName = matchedJob
    ? storedLinks.some((l) => l.kind === 'folder')
      ? "this job's existing Drive folder"
      : sanitizeDriveFolderName(
          [matchedJob.organization, matchedJob.postName].filter((s) => s.trim()).join(' - ')
        )
    : 'Select a job';
  const desiredFileName = selectedFile
    ? buildDesiredFileName(docType, userId, selectedFile)
    : '';
  const badge = docTypeBadge(docType);

  const blockedByWrongPdf =
    isPostMismatch &&
    (Boolean(bestSuggestedJob && bestSuggestedJob.id !== matchedJob?.id) || !mismatchOverride);
  const blockedByDuplicateDoc = Boolean(existingDocForType) && duplicateAction !== 'replace';
  const submitBlocked =
    busy ||
    reading ||
    !selectedFile ||
    !matchedJob ||
    timestampInvalid ||
    blockedByWrongPdf ||
    blockedByDuplicateDoc ||
    crossCheck.errors.length > 0;

  const resetDecisionFlags = () => {
    setDuplicateAction('undecided');
    setMismatchOverride(false);
    setError(null);
  };

  const handleSelectJob = (job: JobRecord | null, extOverride?: ExtractedApplicantCopy | null) => {
    setSelectedJobKey(job ? getJobKey(job) : '');
    resetDecisionFlags();
    const activeExt = extOverride !== undefined ? extOverride : extracted;
    if (job) {
      const stage = suggestStage(docType, job);
      setNextStatus(stage.status);
      setNextPaymentStatus(stage.paymentStatus);
      const extUid = (activeExt?.userId || '').trim();
      if (extUid) {
        setUserId(extUid);
        setUserIdChoice('pdf');
      } else if (job.userId) {
        setUserId(job.userId);
        setUserIdChoice('ledger');
      }
      setPassword(job.password || '');
    }
  };

  const handleChooseDifferentPdf = () => {
    setSelectedFile(null);
    setExtracted(null);
    setAutoMatchedKey('');
    resetDecisionFlags();
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileChange = async (file: File | null) => {
    setError(null);
    setExtracted(null);
    setAutoMatchedKey('');
    resetDecisionFlags();
    setSelectedFile(file);
    if (!file) return;

    if (file.size > 14 * 1024 * 1024) {
      setError('File exceeds the 14 MB limit. Please upload a smaller PDF or image.');
      notify(
        'error',
        'File is too large',
        `This file is ${(file.size / 1048576).toFixed(1)} MB. The limit is 14 MB — upload a smaller copy.`
      );
      return;
    }

    const ai = aiSettings();
    if (!ai[ai.provider].apiKey) {
      setError('AI is not set up, so the document was not read automatically. Set up AI and re-select the file, or pick the job below manually.');
      notify('warning', 'Set up AI first', 'Choose a provider and add your API key to read documents automatically.');
      onNeedAiSettings();
      return;
    }

    setReading(true);
    try {
      const base64 = await readFileAsBase64(file);
      const res = await fetch('/api/extract-applicant-copy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          pdfBase64: base64,
          mimeType: file.type || 'application/pdf',
          ai: { provider: ai.provider, ...ai[ai.provider] },
        }),
      });

      if (res.status === 401) {
        onAuthExpired();
        return;
      }

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw Object.assign(
          new Error(json?.error || `The server returned an error (${res.status}). Please try again.`),
          { title: json?.title, code: json?.code }
        );
      }

      const ext = json.extracted as ExtractedApplicantCopy;
      if (ext.documentType === 'unknown' || (!ext.userId && !ext.postName && !ext.organization)) {
        notify(
          'warning',
          'Could not read this document',
          'No User ID, post or organization was found. Pick the job and enter the details manually below.'
        );
      } else if (!ext.userId) {
        notify(
          'warning',
          'User ID not found',
          'The document was read, but no User ID was detected. Please enter it manually.'
        );
      }
      setExtracted(ext);
      setDocType(ext.documentType);

      const autoMatched = findBestMatchingJob(selectableJobs, ext);
      const chosen = initialJob && !isLockedExpired(initialJob) ? initialJob : autoMatched;

      if (chosen) {
        const key = getJobKey(chosen);
        setSelectedJobKey(key);
        if (!initialJob && autoMatched && getJobKey(autoMatched) === key) {
          setAutoMatchedKey(key);
        }
      } else if (!initialJob) {
        setSelectedJobKey('');
      }

      const resolvedUid = ext.userId || chosen?.userId || '';
      const resolvedPwd = chosen?.password || '';
      setUserId(resolvedUid);
      setPassword(resolvedPwd);
      setUserIdChoice(ext.userId ? 'pdf' : 'ledger');
      // Unpaid PDF is the source of truth (pay-within time minus 72h); other docs never overwrite a saved apply time.
      setAppliedAt(
        ext.documentType === 'applicant_unpaid'
          ? ext.appliedAt || chosen?.appliedAt || ''
          : chosen?.appliedAt || ext.appliedAt || ''
      );
      const chosenPayment = chosen ? parsePaymentMethodFromNotes(chosen.notes) : null;
      if (ext.documentType === 'applicant_unpaid') {
        setFeeDeadline(ext.feeDeadline || chosenPayment?.feeDeadline || '');
        setPaymentInstruction(
          formatPaymentInstructionForDisplay(
            ext.paymentInstruction || chosenPayment?.rawInstructions || ''
          )
        );
      } else {
        setFeeDeadline(chosenPayment?.feeDeadline || ext.feeDeadline || '');
        setPaymentInstruction(
          formatPaymentInstructionForDisplay(
            chosenPayment?.rawInstructions || ext.paymentInstruction || ''
          )
        );
      }

      const stage = suggestStage(ext.documentType, chosen);
      setNextStatus(stage.status);
      setNextPaymentStatus(stage.paymentStatus);

      if (chosen) {
        const pm = computePostNameMatch(ext, chosen.postName);
        const existingSame = findStoredDocForType(chosen.notes, ext.documentType);
        const check = validateJobCrossCheck(
          {
            ...chosen,
            status: stage.status,
            paymentStatus: stage.paymentStatus,
            userId: resolvedUid,
            password: resolvedPwd,
          },
          jobs,
          { previous: chosen, extractedDoc: ext }
        );
        if (pm.level === 'mismatch') {
          notify('error', 'Wrong PDF for this job', `PDF says "${pm.bestPdfLabel}", but selected row is "${chosen.postName}".`);
        } else if (existingSame) {
          notify('warning', 'Duplicate PDF detected', `${existingSame.label} is already saved for "${chosen.postName}". Choose Keep existing or Replace.`);
        } else if (check.errors.length > 0) {
          notify('error', 'Action required before saving', check.errors[0]);
        } else if (check.warnings.length > 0) {
          notify('warning', 'Cross-check job & User ID', check.warnings[0]);
        }
      }
    } catch (err: any) {
      setError(
        err?.message ||
          'Could not read the PDF automatically. You can still pick the job below and upload it to Google Drive.'
      );
      notifyError(
        err,
        'Could not read the document',
        'You can still pick the job below and upload it to Google Drive.'
      );
      if (err?.code === 'AI_SETUP' || err?.code === 'AI_KEY') onNeedAiSettings();
    } finally {
      setReading(false);
    }
  };

  const handleConfirmSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setError('Please choose an Applicant Copy or Admit Card PDF first.');
      notify('warning', 'No file selected', 'Choose an Applicant Copy or Admit Card PDF first.');
      return;
    }
    if (!matchedJob) {
      setError('Please select which job application this PDF belongs to.');
      notify('warning', 'Select a job', 'Choose which job application this PDF belongs to.');
      return;
    }
    if (blockedByWrongPdf) {
      const msg = 'This PDF does not match the selected job post name. Switch to the matching job or upload the right PDF.';
      setError(msg);
      notify('error', 'Wrong PDF for this job', msg);
      return;
    }
    if (blockedByDuplicateDoc) {
      const msg = 'This document type is already saved for this job. Choose Keep existing or Replace with new PDF.';
      setError(msg);
      notify('warning', 'Duplicate PDF blocked', msg);
      return;
    }
    if (timestampInvalid) {
      const msg = 'Application timestamp format is invalid. Example: 2026-12-23T15:09:48+06:00';
      setError(msg);
      notify('error', 'Invalid timestamp', msg);
      return;
    }
    if (missingPaidPassword) {
      const msg = `Password / Key is required before moving to "${nextStatus}" (Paid). Enter the password received after payment.`;
      setError(msg);
      notify('error', 'Password required for Paid', msg);
      return;
    }
    if (crossCheck.errors.length > 0) {
      setError(crossCheck.errors[0]);
      notify('error', 'Cross-check failed', crossCheck.errors[0]);
      return;
    }

    onSubmit({
      job: matchedJob,
      file: selectedFile,
      documentType: docType,
      desiredFileName,
      nextStatus: effectiveNextStatus,
      nextPaymentStatus: effectiveNextPayment,
      userId: userId.trim(),
      password: showPasswordField ? password.trim() : undefined,
      appliedAt: appliedAt.trim(),
      feeDeadline: feeDeadline.trim() || extracted?.feeDeadline || '',
      paymentInstruction:
        formatPaymentInstructionForStorage(paymentInstruction) ||
        formatPaymentInstructionForStorage(extracted?.paymentInstruction || ''),
      examDateHint: extracted?.examDateHint || '',
      extracted,
      replaceExistingUrl:
        existingDocForType && duplicateAction === 'replace' ? existingDocForType.url : undefined,
      correctedFromUserId: isCorrectingUserId ? existingRowUid : undefined,
    });
  };

  const submitLabel = busy
    ? 'Uploading...'
    : existingDocForType && duplicateAction === 'replace'
      ? 'Replace PDF & Update'
      : isCorrectingUserId
        ? 'Save & Correct User ID'
        : 'Save to Drive & Upgrade';

  const switchTarget =
    bestSuggestedJob && (!matchedJob || getJobKey(bestSuggestedJob) !== getJobKey(matchedJob))
      ? bestSuggestedJob
      : null;

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
    >
      <form
        onSubmit={handleConfirmSubmit}
        className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white border-t-4 border-t-teal-500 p-6 shadow-2xl shadow-slate-900/20"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-600 to-indigo-500 text-white shadow-lg shadow-teal-600/30">
              <FileUp className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Upload Applicant Copy / Admit Card
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Cross-checks post name, existing Drive PDFs, organization, and User ID against your Ledger before saving.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close upload dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {/* File drop / picker */}
          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,image/png,image/jpeg,image/webp"
              onChange={(e) => void handleFileChange(e.target.files?.[0] || null)}
              className="hidden"
            />
            <button
              type="button"
              disabled={reading || busy}
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full items-center justify-between gap-3 rounded-xl border-2 border-dashed border-teal-300/70 bg-gradient-to-br from-teal-50/60 to-indigo-50/40 px-4 py-5 text-left transition-all hover:-translate-y-0.5 hover:border-teal-500 hover:shadow-lg hover:shadow-teal-600/10 disabled:opacity-60"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-teal-700 shadow-xs">
                  {reading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-900">
                    {selectedFile ? selectedFile.name : 'Choose Applicant Copy or Admit Card PDF'}
                  </p>
                  <p className="text-xs text-slate-500">
                    {reading
                      ? 'Reading User ID, post name, payment status & timestamp...'
                      : selectedFile
                        ? `${(selectedFile.size / 1024).toFixed(0)} KB · Ready to validate & upload`
                        : 'PDF, PNG, JPG, or WEBP up to 14 MB (Teletalk & bank portals)'}
                  </p>
                </div>
              </div>
              <span className="hidden sm:inline-block rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0">
                {selectedFile ? 'Change' : 'Browse'}
              </span>
            </button>
          </div>

          {matchedJob && storedLinks.length > 0 && !selectedFile && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
              <p className="flex items-center gap-1.5 font-medium text-slate-700">
                <FileCheck2 className="h-3.5 w-3.5 text-teal-700" />
                Already stored in Drive for {matchedJob.postName}:
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {storedLinks.map((link) => (
                  <a
                    key={link.url}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-teal-800 hover:bg-teal-50"
                  >
                    {link.label}
                    <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {selectedFile && !reading && (
            <>
              {/* Extracted summary badge */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/80 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className={`inline-flex shrink-0 items-center rounded border px-2 py-0.5 text-[11px] font-medium ${badge.className}`}>
                    {badge.label}
                  </span>
                  {extracted?.postName && (
                    <span className="truncate text-xs font-medium text-slate-700 max-w-[260px]">
                      {extracted.postName}
                    </span>
                  )}
                </div>
                {(feeDeadline.trim() || extracted?.feeDeadline) && docType === 'applicant_unpaid' && (
                  <span className="font-mono text-[11px] text-amber-800 font-tabular">
                    Pay by {feeDeadline.trim() || extracted?.feeDeadline}
                  </span>
                )}
              </div>

              {/* Match target job row */}
              <label className="block">
                <span className="mb-1 flex items-center justify-between gap-2 text-xs font-medium text-slate-700">
                  <span>Match to application in Google Sheet *</span>
                  {matchedJob && autoMatchedKey === getJobKey(matchedJob) && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700">
                      <Check className="h-3 w-3" />
                      Auto-matched
                    </span>
                  )}
                </span>
                <select
                  value={selectedJobKey}
                  onChange={(e) => {
                    const key = e.target.value;
                    const picked = selectableJobs.find((j) => getJobKey(j) === key) || null;
                    handleSelectJob(picked);
                  }}
                  required
                  className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                >
                  <option value="">-- Select job application --</option>
                  {selectableJobs.map((job) => (
                    <option key={getJobKey(job)} value={getJobKey(job)}>
                      {job.postName} ({getEffectiveStatus(job)})
                      {job.userId ? ` · ID: ${job.userId}` : ''}
                      {job.organization ? ` — ${job.organization}` : ''}
                    </option>
                  ))}
                </select>
              </label>

              {/* Stored Drive documents inventory */}
              {matchedJob && storedLinks.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
                  <p className="flex items-center gap-1.5 font-medium text-slate-700">
                    <FileCheck2 className="h-3.5 w-3.5 text-teal-700" />
                    Already stored for this job:
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {storedLinks.map((link) => {
                      const isDup = existingDocForType?.url === link.url;
                      return (
                        <a
                          key={link.url}
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                            isDup
                              ? 'border-amber-300 bg-amber-100 text-amber-950 hover:bg-amber-200/70'
                              : 'border-slate-200 bg-white text-teal-800 hover:bg-teal-50'
                          }`}
                        >
                          {link.label}
                          {isDup && ' (same type)'}
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Wrong PDF blocker */}
              {matchedJob && isPostMismatch && (
                <div className="space-y-2.5 rounded-lg border border-red-300 bg-red-50 px-3.5 py-3 text-xs text-red-950">
                  <div className="flex items-start gap-2">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                    <div className="min-w-0 space-y-1">
                      <p className="font-semibold text-red-900">Wrong PDF for this job — upload blocked</p>
                      <p className="leading-relaxed text-red-900/90">
                        PDF post name is <strong>&ldquo;{postMatchInfo.bestPdfLabel}&rdquo;</strong>, but selected Ledger row is <strong>&ldquo;{matchedJob.postName}&rdquo;</strong>.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {switchTarget && (
                      <button
                        type="button"
                        onClick={() => handleSelectJob(switchTarget)}
                        className="inline-flex items-center gap-1 rounded-md bg-teal-700 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-teal-800"
                      >
                        Switch to &ldquo;{switchTarget.postName}&rdquo;
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleChooseDifferentPdf}
                      className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-white px-3 py-1.5 text-[11px] font-medium text-red-900 hover:bg-red-100/60"
                    >
                      <FileUp className="h-3 w-3" />
                      Choose different PDF
                    </button>
                  </div>
                  {!switchTarget && (
                    <label className="flex items-start gap-2 rounded-md border border-red-200 bg-white/90 px-2.5 py-2 text-[11px] font-medium text-red-900">
                      <input
                        type="checkbox"
                        checked={mismatchOverride}
                        onChange={(e) => setMismatchOverride(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 rounded border-red-300 text-red-700 focus:ring-red-600"
                      />
                      <span>
                        I confirm this PDF belongs to &ldquo;{matchedJob.postName}&rdquo; (for example, Bangla vs English title translation).
                      </span>
                    </label>
                  )}
                </div>
              )}

              {/* Duplicate PDF blocker */}
              {matchedJob && existingDocForType && (
                <div className="space-y-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-3 text-xs text-amber-950">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <div className="min-w-0 space-y-1">
                      <p className="font-semibold text-amber-950">
                        {existingDocForType.label} is already saved for this job
                      </p>
                      <p className="leading-relaxed text-amber-900">
                        To avoid duplicate files in Google Drive, choose which PDF you want to keep.
                      </p>
                      <a
                        href={existingDocForType.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-teal-800 underline underline-offset-2 hover:text-teal-950"
                      >
                        Preview existing {existingDocForType.label}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={onClose}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
                    >
                      Keep existing PDF (cancel)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDuplicateAction('replace')}
                      className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                        duplicateAction === 'replace'
                          ? 'bg-amber-700 text-white ring-2 ring-amber-400'
                          : 'border border-amber-400 bg-white text-amber-950 hover:bg-amber-100'
                      }`}
                    >
                      <RefreshCw className="h-3 w-3" />
                      {duplicateAction === 'replace'
                        ? 'Will replace old PDF (Trash old)'
                        : 'Replace existing with new PDF'}
                    </button>
                  </div>
                </div>
              )}

              {/* Smart User ID correction prompt */}
              {matchedJob && hasUserIdCorrectionOpportunity && (
                <div className="space-y-2.5 rounded-lg border border-sky-300 bg-sky-50 px-3.5 py-3 text-xs text-sky-950">
                  <div className="flex items-start gap-2">
                    <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-sky-700" />
                    <div className="min-w-0 space-y-1">
                      <p className="font-semibold text-sky-950">Same job post — User ID mismatch detected</p>
                      <p className="leading-relaxed text-sky-900">
                        Ledger currently has <strong className="font-mono">{existingRowUid}</strong>, while this PDF shows <strong className="font-mono">{extractedUid}</strong>. Update it from the PDF if entered wrong earlier.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setUserIdChoice('pdf');
                        setUserId(extractedUid);
                      }}
                      className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                        userIdChoice === 'pdf'
                          ? 'bg-sky-700 text-white shadow-xs'
                          : 'border border-sky-300 bg-white text-sky-900 hover:bg-sky-100'
                      }`}
                    >
                      <Check className="h-3 w-3" />
                      Use PDF ID ({extractedUid}) — Recommended
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setUserIdChoice('ledger');
                        setUserId(existingRowUid);
                      }}
                      className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-[11px] font-medium transition-colors ${
                        userIdChoice === 'ledger'
                          ? 'bg-slate-800 text-white shadow-xs'
                          : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      Keep Ledger ID ({existingRowUid})
                    </button>
                  </div>
                </div>
              )}

              {/* Shared validateJobCrossCheck errors & warnings + extra checks */}
              {matchedJob && !isPostMismatch && (crossCheck.errors.length > 0 || crossCheck.warnings.length > 0 || hasHigherStageDoc || studyingJumpNotice) && (
                <div
                  role="alert"
                  className={`rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed ${
                    crossCheck.errors.length > 0
                      ? 'border-red-200 bg-red-50 text-red-900'
                      : 'border-amber-200 bg-amber-50 text-amber-950'
                  }`}
                >
                  <div className="flex items-start gap-2">
                    {crossCheck.errors.length > 0 ? (
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                    ) : (
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      {[...crossCheck.errors, ...crossCheck.warnings].map((msg, idx) => (
                        <p key={idx}>{msg}</p>
                      ))}
                      {hasHigherStageDoc && (
                        <p>This job already has a Paid Copy or Admit Card stored. Uploading an Unpaid copy is usually unnecessary.</p>
                      )}
                      {studyingJumpNotice && (
                        <p>This job is still in <strong>Studying</strong> stage and will jump directly to <strong>{nextStatus}</strong>.</p>
                      )}
                      {switchTarget && (
                        <button
                          type="button"
                          onClick={() => handleSelectJob(switchTarget)}
                          className="mt-1.5 inline-flex items-center gap-1 rounded border border-teal-700/30 bg-white px-2.5 py-1 text-[11px] font-semibold text-teal-800 hover:bg-teal-50"
                        >
                          Switch to matching row: &ldquo;{switchTarget.postName}&rdquo;
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {matchedJob && !isPostMismatch && crossCheck.errors.length === 0 && crossCheck.warnings.length === 0 && !existingDocForType && !hasUserIdCorrectionOpportunity && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3.5 py-2 text-xs font-medium text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>Validated against Google Sheet Ledger — no conflicts found.</span>
                </div>
              )}

              {/* Status upgrade preview */}
              {matchedJob && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-teal-200 bg-teal-50/60 px-3.5 py-2.5 text-xs text-teal-950">
                  <span className="font-medium">Stage update:</span>
                  <span className="rounded bg-white px-2 py-0.5 font-medium text-slate-700 border border-slate-200">
                    {getEffectiveStatus(matchedJob)}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-teal-700" />
                  <span className="rounded bg-teal-700 px-2 py-0.5 font-medium text-white">
                    {effectiveNextStatus}
                  </span>
                  <span className="ml-auto font-mono text-[11px] text-teal-900">
                    Payment: {effectiveNextPayment}
                  </span>
                </div>
              )}

              {/* Editable extracted fields */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-700">User ID</span>
                  <input
                    type="text"
                    value={userId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setUserId(val);
                      const upper = val.trim().toUpperCase();
                      if (upper && upper === extractedUid) setUserIdChoice('pdf');
                      else if (upper && upper === existingRowUid) setUserIdChoice('ledger');
                    }}
                    placeholder="e.g., ZKGW2VDL"
                    className={`w-full rounded-xl border-2 px-3 py-2 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 ${
                      crossCheck.errors.length > 0
                        ? 'border-red-400 bg-red-50/40 focus:border-red-600 focus:ring-red-600/15'
                        : isCorrectingUserId
                          ? 'border-sky-400 bg-sky-50/40 focus:border-sky-600 focus:ring-sky-600/15'
                          : 'border-slate-200 focus:border-teal-500 focus:ring-teal-500/20'
                    }`}
                  />
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-700">Document Type</span>
                  <select
                    value={docType}
                    onChange={(e) => {
                      const nextDoc = e.target.value as ApplicantDocumentType;
                      setDocType(nextDoc);
                      setDuplicateAction('undecided');
                      const stage = suggestStage(nextDoc, matchedJob);
                      setNextStatus(stage.status);
                      setNextPaymentStatus(stage.paymentStatus);
                    }}
                    className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  >
                    <option value="applicant_unpaid">Applicant&apos;s Copy [UNPAID]</option>
                    <option value="applicant_paid">Applicant&apos;s Copy [PAID]</option>
                    <option value="admit_card">Admit Card</option>
                    <option value="unknown">Other Document</option>
                  </select>
                </label>

                {showPasswordField && (
                  <label className="block sm:col-span-2">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      {isNeedsSetupTarget
                        ? 'Password / Key (optional — entering marks Paid & Confirmed)'
                        : `Password / Key * (required for Paid / ${nextStatus})`}
                    </span>
                    <input
                      type="text"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required={isPaidUploadStage}
                      placeholder={
                        isNeedsSetupTarget
                          ? 'Enter password if already paid (auto-promotes to Paid)'
                          : 'Enter password received after payment'
                      }
                      className={`w-full rounded-xl border-2 px-3 py-2 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 ${
                        missingPaidPassword
                          ? 'border-red-400 bg-red-50/40 focus:border-red-600 focus:ring-red-600/15'
                          : 'border-slate-200 focus:border-teal-500 focus:ring-teal-500/20'
                      }`}
                    />
                    {isNeedsSetupTarget && normalizedPwdInput && (
                      <span className="mt-1 block text-[11px] font-medium text-emerald-700">
                        Password detected — will auto-promote to Paid &amp; Confirmed.
                      </span>
                    )}
                    {missingPaidPassword && (
                      <span className="mt-1 block text-[11px] text-red-700">
                        You only get the password after payment — enter it before saving Paid / Admit Card status.
                      </span>
                    )}
                  </label>
                )}

                <label className="block sm:col-span-2">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                    Application Timestamp (PDF &ldquo;pay within&rdquo; time minus 72h)
                  </span>
                  <input
                    type="text"
                    value={appliedAt}
                    onChange={(e) => setAppliedAt(e.target.value)}
                    placeholder="2026-12-23T15:09:48+06:00"
                    className={`w-full rounded-xl border-2 px-3 py-2 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 ${
                      timestampInvalid
                        ? 'border-red-400 bg-red-50/40 focus:border-red-600 focus:ring-red-600/15'
                        : 'border-slate-200 focus:border-teal-500 focus:ring-teal-500/20'
                    }`}
                  />
                  {timestampInvalid ? (
                    <span className="mt-1 block text-[11px] text-red-700">
                      Invalid date/time format. Example: 2026-12-23T15:09:48+06:00
                    </span>
                  ) : (
                    appliedAt.trim() && (
                      <span className="mt-1 block text-[11px] text-emerald-700">
                        Payment countdown ends{' '}
                        {new Date(timestampMs + 72 * 60 * 60 * 1000).toLocaleString('en-GB', {
                          timeZone: 'Asia/Dhaka',
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                          hour12: true,
                        })}{' '}
                        BST.
                      </span>
                    )
                  )}
                </label>

                {docType === 'applicant_unpaid' && (
                  <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/50 p-3.5 sm:col-span-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-amber-950">
                        Payment Method &amp; SMS Steps (saved to job details)
                      </span>
                      <span className="text-[11px] font-medium text-amber-800">
                        {extracted?.paymentInstruction
                          ? 'Extracted from PDF — verify before saving'
                          : 'Paste from unpaid copy bottom if absent'}
                      </span>
                    </div>
                    <label className="block">
                      <span className="mb-1 block text-[11px] font-semibold text-slate-700">
                        Fee Payment Deadline (from PDF)
                      </span>
                      <input
                        type="text"
                        value={feeDeadline}
                        onChange={(e) => setFeeDeadline(e.target.value)}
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
                        value={paymentInstruction}
                        onChange={(e) => setPaymentInstruction(e.target.value)}
                        placeholder={'Your User ID: HYUMZABR, pay within 2026-12-22 20:30:56 by Teletalk prepaid SMS.\n1st - SMS Format: ACC <space> <User ID> and send SMS to 16222\n[Example : ACC HYUMZABR]. 1st-SMS Reply: Returns a PIN (8 Digits)\n2nd - SMS Format: ACC <space> <YES> <space> <PIN> and send SMS to 16222'}
                        className="w-full rounded-xl border border-amber-200 bg-white px-3 py-2 font-mono text-[11px] leading-relaxed text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                      />
                    </label>
                  </div>
                )}
              </div>

              {/* Google Drive destination preview */}
              <div className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                <FolderPlus className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
                <div className="min-w-0">
                  <p className="font-medium text-slate-800">Google Drive destination</p>
                  <p className="mt-0.5 break-all font-mono text-[11px] text-slate-500">
                    JobVault Documents / {targetFolderName} / {desiredFileName}
                  </p>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitBlocked}
            className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
