import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  FileUp,
  FolderPlus,
  Loader2,
  X,
} from 'lucide-react';
import type {
  ApplicantDocumentType,
  ApplicationStatus,
  ExtractedApplicantCopy,
  JobRecord,
  PaymentStatus,
} from '../types';
import { getEffectiveStatus, isLockedExpired, validateJobCrossCheck } from '../lib/deadlines';
import { sanitizeDriveFileName, sanitizeDriveFolderName } from '../lib/googleDrive';
import { notify, notifyError } from '../lib/notify';

export interface ApplicantCopySubmission {
  job: JobRecord;
  file: File;
  documentType: ApplicantDocumentType;
  desiredFileName: string;
  nextStatus: ApplicationStatus;
  nextPaymentStatus: PaymentStatus;
  userId: string;
  appliedAt: string;
  feeDeadline: string;
  paymentInstruction: string;
  examDateHint: string;
  extracted?: ExtractedApplicantCopy | null;
}

interface UploadApplicantCopyModalProps {
  open: boolean;
  token: string;
  jobs: JobRecord[];
  initialJob?: JobRecord | null;
  busy: boolean;
  onClose: () => void;
  onAuthExpired: () => void;
  onSubmit: (submission: ApplicantCopySubmission) => void;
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

function findBestMatchingJob(
  jobs: JobRecord[],
  extracted: ExtractedApplicantCopy
): JobRecord | null {
  const candidates = jobs.filter((j) => !isLockedExpired(j));
  if (!candidates.length) return null;

  const targetUid = extracted.userId.trim().toUpperCase();
  const names = [
    extracted.postName,
    extracted.postNameEnglish,
    extracted.postNameBangla,
  ]
    .map(normText)
    .filter(Boolean);
  const extOrg = normText(extracted.organization);

  let bestJob: JobRecord | null = null;
  let bestScore = 0;

  for (const job of candidates) {
    let score = 0;
    const jobPost = normText(job.postName);
    const jobOrg = normText(job.organization);
    const effStatus = getEffectiveStatus(job);

    if (targetUid && job.userId.trim().toUpperCase() === targetUid) {
      score += 200;
    }

    for (const n of names) {
      if (!n || !jobPost) continue;
      if (jobPost === n) {
        score = Math.max(score, score + 100);
      } else if (jobPost.includes(n) || n.includes(jobPost)) {
        score = Math.max(score, score + 65);
      } else {
        const tokens = n.split(' ').filter((t) => t.length >= 2);
        const hits = tokens.filter((t) => jobPost.includes(t)).length;
        if (hits > 0 && tokens.length > 0) {
          score += Math.round((hits / tokens.length) * 40);
        }
      }
    }

    if (extOrg && jobOrg && (jobOrg.includes(extOrg) || extOrg.includes(jobOrg))) {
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

  return bestScore >= 20 ? bestJob : null;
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
      return {
        label: "Applicant's Copy [UNPAID]",
        className: 'border-amber-200 bg-amber-50 text-amber-900',
      };
    case 'applicant_paid':
      return {
        label: "Applicant's Copy [PAID]",
        className: 'border-emerald-200 bg-emerald-50 text-emerald-900',
      };
    case 'admit_card':
      return {
        label: 'Admit Card',
        className: 'border-teal-200 bg-teal-50 text-teal-900',
      };
    default:
      return {
        label: 'Application Document',
        className: 'border-slate-200 bg-slate-100 text-slate-800',
      };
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
  onSubmit,
}: UploadApplicantCopyModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extracted, setExtracted] = useState<ExtractedApplicantCopy | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string>('');
  const [userId, setUserId] = useState('');
  const [appliedAt, setAppliedAt] = useState('');
  const [docType, setDocType] = useState<ApplicantDocumentType>('applicant_unpaid');
  const [nextStatus, setNextStatus] = useState<ApplicationStatus>('Applied - Payment Pending');
  const [nextPaymentStatus, setNextPaymentStatus] = useState<PaymentStatus>('Pending');

  const selectableJobs = useMemo(
    () => jobs.filter((j) => !isLockedExpired(j)),
    [jobs]
  );

  useEffect(() => {
    if (!open) return;
    setSelectedFile(null);
    setReading(false);
    setError(null);
    setExtracted(null);
    setUserId(initialJob?.userId || '');
    setAppliedAt(initialJob?.appliedAt || '');
    setDocType('applicant_unpaid');
    setSelectedJobId(initialJob?.id || '');
    const initialStage = suggestStage('applicant_unpaid', initialJob || null);
    setNextStatus(initialStage.status);
    setNextPaymentStatus(initialStage.paymentStatus);
  }, [open, initialJob]);

  if (!open) return null;

  const matchedJob = selectableJobs.find((j) => j.id === selectedJobId) || null;
  // Plain values (not hooks): this runs after the `if (!open) return null` early return
  const bestSuggestedJob = extracted ? findBestMatchingJob(selectableJobs, extracted) : null;
  const crossCheck = matchedJob
    ? validateJobCrossCheck(
        { ...matchedJob, status: nextStatus, paymentStatus: nextPaymentStatus, userId },
        jobs,
        { previous: matchedJob, extractedDoc: extracted }
      )
    : { errors: [] as string[], warnings: [] as string[] };
  const targetFolderName = matchedJob
    ? sanitizeDriveFolderName(matchedJob.postName)
    : extracted?.postNameEnglish || extracted?.postName
      ? sanitizeDriveFolderName(extracted.postNameEnglish || extracted.postName)
      : 'Select a job';
  const desiredFileName = selectedFile
    ? buildDesiredFileName(docType, userId, selectedFile)
    : '';
  const badge = docTypeBadge(docType);

  const handleFileChange = async (file: File | null) => {
    setError(null);
    setExtracted(null);
    setSelectedFile(file);
    if (!file) return;

    if (file.size > 14 * 1024 * 1024) {
      setError('File exceeds the 14 MB limit. Please upload a smaller PDF or image.');
      notify('error', 'File is too large', `This file is ${(file.size / 1048576).toFixed(1)} MB. The limit is 14 MB — upload a smaller copy.`);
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
        notify('warning', 'Could not read this document', 'No User ID, post or organization was found. Pick the job and enter the details manually below.');
      } else if (!ext.userId) {
        notify('warning', 'User ID not found', 'The document was read, but no User ID was detected. Please enter it manually.');
      }
      setExtracted(ext);
      setDocType(ext.documentType);

      const autoMatched = findBestMatchingJob(selectableJobs, ext);
      const chosen =
        initialJob && !isLockedExpired(initialJob)
          ? initialJob
          : autoMatched;

      if (chosen) {
        setSelectedJobId(chosen.id);
      }

      const resolvedUid = ext.userId || chosen?.userId || '';
      setUserId(resolvedUid);
      setAppliedAt(ext.appliedAt || chosen?.appliedAt || new Date().toISOString());

      const stage = suggestStage(ext.documentType, chosen);
      setNextStatus(stage.status);
      setNextPaymentStatus(stage.paymentStatus);

      if (chosen) {
        const check = validateJobCrossCheck(
          { ...chosen, status: stage.status, paymentStatus: stage.paymentStatus, userId: resolvedUid },
          jobs,
          { previous: chosen, extractedDoc: ext }
        );
        if (check.errors.length > 0) {
          notify('error', 'User ID / Job mismatch', check.errors[0]);
        } else if (check.warnings.length > 0) {
          notify('warning', 'Cross-check job & User ID', check.warnings[0]);
        }
      }
    } catch (err: any) {
      setError(
        err?.message ||
          'Could not read the PDF automatically. You can still pick the job below and upload it to Google Drive.'
      );
      notifyError(err, 'Could not read the document', 'You can still pick the job below and upload it to Google Drive.');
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
      nextStatus,
      nextPaymentStatus,
      userId: userId.trim(),
      appliedAt: appliedAt.trim() || new Date().toISOString(),
      feeDeadline: extracted?.feeDeadline || '',
      paymentInstruction: extracted?.paymentInstruction || '',
      examDateHint: extracted?.examDateHint || '',
      extracted,
    });
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
    >
      <form
        onSubmit={handleConfirmSubmit}
        className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-3.5">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Upload Applicant Copy / Admit Card
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Saves the PDF to your Google Drive folder by job title and auto-updates status, User ID, and 72-hour timer.
            </p>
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
              className="flex w-full items-center justify-between gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-4 text-left transition-colors hover:border-teal-600 hover:bg-teal-50/40 disabled:opacity-60"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-teal-700 shadow-xs">
                  {reading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <FileUp className="h-4 w-4" />
                  )}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-900">
                    {selectedFile
                      ? selectedFile.name
                      : 'Choose Applicant Copy or Admit Card PDF'}
                  </p>
                  <p className="text-xs text-slate-500">
                    {reading
                      ? 'Reading User ID, post name, payment status & timestamp...'
                      : selectedFile
                        ? `${(selectedFile.size / 1024).toFixed(0)} KB · Ready to upload to Drive`
                        : 'PDF, PNG, JPG, or WEBP up to 14 MB (Teletalk & bank portals)'}
                  </p>
                </div>
              </div>
              <span className="hidden sm:inline-block rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0">
                {selectedFile ? 'Change' : 'Browse'}
              </span>
            </button>
          </div>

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
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                  {extracted?.postName && (
                    <span className="truncate text-xs font-medium text-slate-700 max-w-[260px]">
                      {extracted.postName}
                    </span>
                  )}
                </div>
                {extracted?.feeDeadline && docType === 'applicant_unpaid' && (
                  <span className="font-mono text-[11px] text-amber-800 font-tabular">
                    Pay by {extracted.feeDeadline}
                  </span>
                )}
              </div>

              {/* Match target job row */}
              <label className="block">
                <span className="mb-1 flex items-center justify-between text-xs font-medium text-slate-700">
                  <span>Match to application in Google Sheet *</span>
                  {extracted && matchedJob && !initialJob && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700">
                      <Check className="h-3 w-3" />
                      Auto-matched
                    </span>
                  )}
                </span>
                <select
                  value={selectedJobId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedJobId(id);
                    const picked = selectableJobs.find((j) => j.id === id) || null;
                    if (picked) {
                      const stage = suggestStage(docType, picked);
                      setNextStatus(stage.status);
                      setNextPaymentStatus(stage.paymentStatus);
                      setUserId(extracted?.userId || picked.userId || '');
                    }
                  }}
                  required
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                >
                  <option value="">-- Select job application --</option>
                  {selectableJobs.map((job) => (
                    <option key={`${job.id}-${job.rowNumber}`} value={job.id}>
                      {job.postName} ({getEffectiveStatus(job)})
                      {job.userId ? ` · ID: ${job.userId}` : ''}
                      {job.organization ? ` — ${job.organization}` : ''}
                    </option>
                  ))}
                </select>
              </label>

              {matchedJob && (crossCheck.errors.length > 0 || crossCheck.warnings.length > 0) && (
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
                      {bestSuggestedJob && bestSuggestedJob.id !== matchedJob.id && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedJobId(bestSuggestedJob.id);
                            const stage = suggestStage(docType, bestSuggestedJob);
                            setNextStatus(stage.status);
                            setNextPaymentStatus(stage.paymentStatus);
                            setUserId(extracted?.userId || bestSuggestedJob.userId || '');
                            setError(null);
                          }}
                          className="mt-1.5 inline-flex items-center gap-1 rounded border border-teal-700/30 bg-white px-2.5 py-1 text-[11px] font-semibold text-teal-800 hover:bg-teal-50"
                        >
                          Switch to matching row: &ldquo;{bestSuggestedJob.postName}&rdquo;
                        </button>
                      )}
                    </div>
                  </div>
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
                    {nextStatus}
                  </span>
                  <span className="ml-auto font-mono text-[11px] text-teal-900">
                    Payment: {nextPaymentStatus}
                  </span>
                </div>
              )}

              {/* Editable extracted fields */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-700">
                    User ID
                  </span>
                  <input
                    type="text"
                    value={userId}
                    onChange={(e) => setUserId(e.target.value)}
                    placeholder="e.g., ZKGW2VDL"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-700">
                    Document Type
                  </span>
                  <select
                    value={docType}
                    onChange={(e) => {
                      const nextDoc = e.target.value as ApplicantDocumentType;
                      setDocType(nextDoc);
                      const stage = suggestStage(nextDoc, matchedJob);
                      setNextStatus(stage.status);
                      setNextPaymentStatus(stage.paymentStatus);
                    }}
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                  >
                    <option value="applicant_unpaid">Applicant&apos;s Copy [UNPAID]</option>
                    <option value="applicant_paid">Applicant&apos;s Copy [PAID]</option>
                    <option value="admit_card">Admit Card</option>
                    <option value="unknown">Other Document</option>
                  </select>
                </label>

                <label className="block sm:col-span-2">
                  <span className="mb-1 block text-xs font-medium text-slate-700">
                    Application Timestamp (starts 72h payment alert timer)
                  </span>
                  <input
                    type="text"
                    value={appliedAt}
                    onChange={(e) => setAppliedAt(e.target.value)}
                    placeholder="2026-12-23T15:09:48+06:00"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                  />
                </label>
              </div>

              {/* Google Drive destination preview */}
              <div className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                <FolderPlus className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
                <div className="min-w-0">
                  <p className="font-medium text-slate-800">
                    Google Drive destination
                  </p>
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
            disabled={busy || reading || !selectedFile || !matchedJob || crossCheck.errors.length > 0}
            className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
          >
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Uploading...
              </>
            ) : (
              'Save to Drive & Upgrade'
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
