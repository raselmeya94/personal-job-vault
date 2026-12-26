import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  Check,
  CheckCheck,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FileUp,
  Link2,
  Maximize2,
  Minimize2,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  APPLICATION_STATUSES,
  PAYMENT_STATUSES,
  type ApplicationStatus,
  type ExtractedCircular,
  type ExtractedPostSummary,
  type GovJobDetails,
  type JobRecord,
  type PaymentStatus,
} from '../types';
import { generateJobId } from '../lib/googleSheets';
import {
  assessCircularDeadline,
  formatTime12h,
  isPaidOrBeyondStage,
  normalizePasswordValue,
  parseScheduleDateTime,
} from '../lib/deadlines';
import { PdfCanvasViewer } from './PdfCanvasViewer';
import { notify, notifyError } from '../lib/notify';
import { aiSettings } from '../lib/aiSettings';

export type ExtractInputMode = 'upload' | 'url' | 'text';

export interface ExtractDraftState {
  organization: string;
  postName: string;
  circularRef: string;
  grade: string;
  salary: string;
  vacancies: string;
  startDate: string;
  endDate: string;
  qualifications: string;
  ageLimit: string;
  applicationFee: string;
  applyUrl: string;
  status: ApplicationStatus;
  paymentStatus: PaymentStatus;
  paymentRef: string;
  userId: string;
  password: string;
  notes: string;
}

export interface GovJobExtractPrefill {
  organization: string;
  postName: string;
  circularRef: string;
  vacancies: string;
  startDate: string;
  endDate: string;
  ageLimit: string;
  applyUrl: string;
  pdfUrl: string;
}

export interface ExtractSessionState {
  mode: ExtractInputMode;
  selectedFile: File | null;
  pdfUrl: string;
  rawText: string;
  posts: ExtractedPostSummary[];
  selectedPostIdx: number;
  checkedPostIndices: number[];
  savedPostIndices: number[];
  hasExtracted: boolean;
  draft: ExtractDraftState;
  govJobPrefill: GovJobExtractPrefill | null;
}

export function createEmptyExtractDraft(): ExtractDraftState {
  return {
    organization: '',
    postName: '',
    circularRef: '',
    grade: '',
    salary: '',
    vacancies: '',
    startDate: '',
    endDate: '',
    qualifications: '',
    ageLimit: '',
    applicationFee: '',
    applyUrl: '',
    status: 'Studying',
    paymentStatus: 'Unpaid',
    paymentRef: '',
    userId: '',
    password: '',
    notes: '',
  };
}

export function createEmptyExtractSession(initialPdfUrl = ''): ExtractSessionState {
  return {
    mode: initialPdfUrl ? 'url' : 'upload',
    selectedFile: null,
    pdfUrl: initialPdfUrl,
    rawText: '',
    posts: [],
    selectedPostIdx: -1,
    checkedPostIndices: [],
    savedPostIndices: [],
    hasExtracted: false,
    draft: createEmptyExtractDraft(),
    govJobPrefill: null,
  };
}

export function createGovJobExtractSession(job: GovJobDetails): ExtractSessionState {
  const pdfUrl = job.circularPdfUrl.trim();
  const prefill: GovJobExtractPrefill = {
    organization: job.orgName.trim(),
    postName: job.postName.trim(),
    circularRef: job.circularRef.trim(),
    vacancies: job.vacancies.trim(),
    startDate: job.startDate.trim(),
    endDate: job.endDate.trim(),
    ageLimit: job.ageLimit.trim(),
    applyUrl: job.applyUrl.trim(),
    pdfUrl,
  };
  return {
    ...createEmptyExtractSession(pdfUrl),
    mode: pdfUrl ? 'url' : 'upload',
    govJobPrefill: prefill,
    draft: {
      ...createEmptyExtractDraft(),
      organization: prefill.organization,
      postName: prefill.postName,
      circularRef: prefill.circularRef,
      vacancies: prefill.vacancies,
      startDate: prefill.startDate,
      endDate: prefill.endDate,
      ageLimit: prefill.ageLimit,
      applyUrl: prefill.applyUrl,
    },
  };
}

interface ExtractCircularViewProps {
  token: string;
  saving: boolean;
  session: ExtractSessionState;
  onSessionChange: Dispatch<SetStateAction<ExtractSessionState>>;
  onRequestSave: (record: JobRecord, sourcePostIdx?: number) => void;
  onRequestSaveBatch: (records: JobRecord[], sourcePostIndices: number[]) => void;
  onViewLedger: () => void;
  onAuthExpired: () => void;
  onNeedAiSettings: () => void;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

function isValidIsoDateOrDateTime(val: string): boolean {
  return parseScheduleDateTime(val) !== null;
}

function toDatetimeLocalValue(val: string): string {
  const parsed = parseScheduleDateTime(val);
  if (!parsed) return '';
  return `${parsed.date}T${parsed.time || '20:00'}`;
}

function fromDatetimeLocalValue(val: string): string {
  const cleaned = val.trim();
  if (!cleaned) return '';
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(cleaned);
  return match ? `${match[1]} ${match[2]}` : cleaned;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function ExtractCircularView({
  token,
  saving,
  session,
  onSessionChange,
  onRequestSave,
  onRequestSaveBatch,
  onViewLedger,
  onAuthExpired,
  onNeedAiSettings,
}: ExtractCircularViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const startDatePickerRef = useRef<HTMLInputElement | null>(null);
  const endDatePickerRef = useRef<HTMLInputElement | null>(null);

  const {
    mode,
    selectedFile,
    pdfUrl,
    rawText,
    posts,
    selectedPostIdx,
    checkedPostIndices,
    savedPostIndices,
    hasExtracted,
    draft,
    govJobPrefill,
  } = session;

  const updateDraft = (
    updater:
      | Partial<ExtractDraftState>
      | ((prev: ExtractDraftState) => ExtractDraftState)
  ) => {
    onSessionChange((prev) => ({
      ...prev,
      draft:
        typeof updater === 'function'
          ? updater(prev.draft)
          : { ...prev.draft, ...updater },
    }));
  };

  const [extracting, setExtracting] = useState(false);
  const [extractStage, setExtractStage] = useState<'idle' | 'downloading' | 'reading'>('idle');
  const [error, setError] = useState<string | null>(null);

  // Live PDF / image preview state for cross-checking extracted fields
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewBytes, setPreviewBytes] = useState<Uint8Array | null>(null);
  const [previewMime, setPreviewMime] = useState<string>('');
  const [previewTitle, setPreviewTitle] = useState<string>('');
  const [previewPageCount, setPreviewPageCount] = useState<number>(0);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(true);
  const [expandedPreview, setExpandedPreview] = useState(false);
  const [imageZoomed, setImageZoomed] = useState(false);
  const [pdfViewerMode, setPdfViewerMode] = useState<'canvas' | 'native'>('canvas');

  const previewUrlRef = useRef<string | null>(null);
  const autoLoadedUrlRef = useRef<string>('');
  const abortControllerRef = useRef<AbortController | null>(null);

  const detectMimeFromBytes = (bytes: Uint8Array, fallbackMime: string): string => {
    if (
      bytes.byteLength >= 5 &&
      bytes[0] === 0x25 && // %
      bytes[1] === 0x50 && // P
      bytes[2] === 0x44 && // D
      bytes[3] === 0x46 && // F
      bytes[4] === 0x2d    // -
    ) {
      return 'application/pdf';
    }
    if (
      bytes.byteLength >= 4 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    ) {
      return 'image/png';
    }
    if (
      bytes.byteLength >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff
    ) {
      return 'image/jpeg';
    }
    if (
      bytes.byteLength >= 12 &&
      bytes[0] === 0x52 && // R
      bytes[1] === 0x49 && // I
      bytes[2] === 0x46 && // F
      bytes[3] === 0x46 && // F
      bytes[8] === 0x57 && // W
      bytes[9] === 0x45 && // E
      bytes[10] === 0x42 && // B
      bytes[11] === 0x50    // P
    ) {
      return 'image/webp';
    }
    return fallbackMime;
  };

  const replacePreviewBlob = (
    nextUrl: string | null,
    mime = '',
    title = '',
    bytes: Uint8Array | null = null
  ) => {
    if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    previewUrlRef.current = nextUrl;
    setPreviewUrl(nextUrl);
    setPreviewBytes(bytes);
    setPreviewMime(mime);
    setPreviewTitle(title);
    setPreviewPageCount(0);
    setImageZoomed(false);
  };

  useEffect(() => {
    return () => {
      if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  const loadUrlPreview = async (
    targetUrl: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; error?: string }> => {
    const cleaned = targetUrl.trim();
    if (!cleaned || !isSafeHttpUrl(cleaned)) {
      notify('warning', 'Invalid PDF link', 'Please enter a valid PDF link starting with https:// or http://.');
      return { ok: false, error: 'Please enter a valid PDF link starting with https:// or http://.' };
    }

    setPreviewLoading(true);
    setPreviewError(null);
    setShowPreview(true);
    try {
      const res = await fetch('/api/preview-circular', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ pdfUrl: cleaned }),
        signal,
      });

      if (res.status === 401) {
        onAuthExpired();
        return { ok: false, error: 'Your Google session expired.' };
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const msg = errJson?.error || 'Could not load inline preview for this link.';
        replacePreviewBlob(null);
        setPreviewError(msg);
        notifyError({ ...errJson, message: msg }, 'Could not load the PDF preview');
        return { ok: false, error: msg };
      }

      const headerType = (res.headers.get('content-type') || 'application/pdf')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const arrayBuf = await res.arrayBuffer();
      const rawBytes = new Uint8Array(arrayBuf);
      const detectedMime = detectMimeFromBytes(rawBytes, headerType);

      if (detectedMime.startsWith('text/html') || rawBytes.byteLength < 10) {
        const msg =
          'That URL returned an HTML webpage instead of a PDF file. Download the PDF and use Upload PDF instead.';
        replacePreviewBlob(null);
        setPreviewError(msg);
        notify('error', 'That link is not a PDF', msg);
        return { ok: false, error: msg };
      }

      const blob = new Blob([rawBytes], { type: detectedMime });
      const objectUrl = URL.createObjectURL(blob);
      const urlName = cleaned.split('/').pop()?.split('?')[0] || 'Circular preview';
      autoLoadedUrlRef.current = cleaned;
      replacePreviewBlob(
        objectUrl,
        detectedMime,
        urlName,
        detectedMime === 'application/pdf' ? rawBytes : null
      );
      return { ok: true };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { ok: false, error: 'Cancelled.' };
      }
      const msg = err?.message || 'Could not load PDF preview.';
      replacePreviewBlob(null);
      setPreviewError(msg);
      notifyError(err, 'Could not load the PDF preview');
      return { ok: false, error: msg };
    } finally {
      setPreviewLoading(false);
    }
  };

  // Restore local PDF/image preview seamlessly when returning from another tab
  useEffect(() => {
    if (mode === 'upload' && selectedFile) {
      if (!previewUrlRef.current || previewTitle !== selectedFile.name) {
        void handleSelectFile(selectedFile);
      }
    } else if (
      mode === 'url' &&
      hasExtracted &&
      pdfUrl.trim() &&
      isSafeHttpUrl(pdfUrl.trim()) &&
      !previewUrlRef.current &&
      autoLoadedUrlRef.current !== pdfUrl.trim()
    ) {
      autoLoadedUrlRef.current = pdfUrl.trim();
      void loadUrlPreview(pdfUrl.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, selectedFile, hasExtracted, pdfUrl]);

  // Prefill from Gov Jobs / extract_url should preview immediately without waiting for extraction.
  useEffect(() => {
    if (mode !== 'url' || hasExtracted) return;
    const cleaned = pdfUrl.trim();
    if (!cleaned || !isSafeHttpUrl(cleaned) || !/\.pdf($|\?)/i.test(cleaned)) return;
    if (previewUrlRef.current || autoLoadedUrlRef.current === cleaned) return;
    autoLoadedUrlRef.current = cleaned;
    void loadUrlPreview(cleaned);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, hasExtracted, pdfUrl]);

  const handleSelectFile = async (file: File | null) => {
    onSessionChange((prev) => ({ ...prev, selectedFile: file, govJobPrefill: null }));
    setError(null);
    setPreviewError(null);
    if (file) {
      try {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const detectedMime = detectMimeFromBytes(bytes, file.type || 'application/pdf');
        const objUrl = URL.createObjectURL(new Blob([bytes], { type: detectedMime }));
        replacePreviewBlob(
          objUrl,
          detectedMime,
          file.name,
          detectedMime === 'application/pdf' ? bytes : null
        );
      } catch {
        const objUrl = URL.createObjectURL(file);
        replacePreviewBlob(objUrl, file.type || 'application/pdf', file.name, null);
      }
      setShowPreview(true);
    } else {
      replacePreviewBlob(null);
    }
  };

  const handleCancelExtract = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setExtracting(false);
    setExtractStage('idle');
    setPreviewLoading(false);
  };

  const handleExtract = async () => {
    setError(null);
    const ai = aiSettings();
    if (!ai[ai.provider].apiKey) {
      notify('warning', 'Set up AI first', 'Choose a provider and add your API key, then click Extract again.');
      onNeedAiSettings();
      return;
    }
    let body: Record<string, string> = {};

    const controller = new AbortController();
    abortControllerRef.current = controller;

    if (mode === 'upload') {
      if (!selectedFile) {
        setError('Please select a circular PDF or image file first.');
        notify('warning', 'No file selected', 'Choose a circular PDF or image to upload first.');
        return;
      }
      if (selectedFile.size > 14 * 1024 * 1024) {
        setError('File exceeds the 14 MB limit. Please upload a smaller PDF or image.');
        notify('error', 'File is too large', `This file is ${(selectedFile.size / 1048576).toFixed(1)} MB. The limit is 14 MB — compress it or upload a smaller copy.`);
        return;
      }
      const base64 = await readFileAsBase64(selectedFile).catch(() => '');
      if (!base64) {
        setError('Could not read the selected file.');
        notify('error', 'Could not read the file', 'The browser could not open this file. Re-select it, or try a different copy.');
        return;
      }
      body = {
        pdfBase64: base64,
        mimeType: selectedFile.type || 'application/pdf',
      };
      if (!previewUrl) {
        handleSelectFile(selectedFile);
      }
    } else if (mode === 'url') {
      const cleaned = pdfUrl.trim();
      if (!cleaned || !/^https?:\/\//i.test(cleaned)) {
        setError('Please enter a valid PDF link starting with https:// or http://.');
        notify('warning', 'Invalid PDF link', 'Please enter a valid PDF link starting with https:// or http://.');
        return;
      }

      // Step 1: Download & cache the PDF once (separate HTTP window from AI extraction)
      setExtracting(true);
      setExtractStage('downloading');
      const dl = await loadUrlPreview(cleaned, controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      if (!dl.ok) {
        setExtracting(false);
        setExtractStage('idle');
        setError(
          dl.error ||
            'Could not download the PDF from that portal. Download it in your browser and use Upload PDF instead.'
        );
        return;
      }
      body = { pdfUrl: cleaned, sourceUrl: cleaned };
    } else {
      if (rawText.trim().length < 20) {
        setError('Please paste at least a short paragraph of circular details.');
        notify('warning', 'Not enough text', 'Paste at least a short paragraph (20+ characters) of the circular details.');
        return;
      }
      body = { rawText: rawText.trim() };
    }

    setExtracting(true);
    setExtractStage('reading');
    try {
      const res = await fetch('/api/extract-circular', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ...body, ai: { provider: ai.provider, ...ai[ai.provider] } }),
        signal: controller.signal,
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
      if (!json?.extracted) {
        throw new Error('The server sent an empty result. Please try again.');
      }

      const ext = json.extracted as ExtractedCircular;
      const extractedPosts = ext.additionalPosts || [];
      const prefill = govJobPrefill;
      const wantedPost = (prefill?.postName || '').trim().toLowerCase();
      const matchedPost =
        wantedPost
          ? extractedPosts.find((post) => post.postName.trim().toLowerCase() === wantedPost) ||
            extractedPosts.find((post) => {
              const name = post.postName.trim().toLowerCase();
              return Boolean(name) && (name.includes(wantedPost) || wantedPost.includes(name));
            }) ||
            null
          : null;

      // Tell the user exactly what could NOT be read, so nothing is saved blindly
      const missing: string[] = [];
      if (!prefill?.organization && !ext.organization) missing.push('organization');
      if (!prefill?.postName && !extractedPosts.length && !ext.postName) missing.push('post name');
      if (!prefill?.startDate && !ext.startDate) missing.push('application start date');
      if (!prefill?.endDate && !ext.endDate) missing.push('application deadline');
      if (missing.length >= 4) {
        notify('error', 'Nothing useful was found', 'No organization, post or dates could be read. This may not be a job circular, or the scan is too blurry. Try a clearer copy or paste the text.');
      } else if (missing.length) {
        notify('warning', 'Extracted, but some details are missing', `Could not find: ${missing.join(', ')}. Check the PDF preview and fill these in before saving.`, 12000);
      } else {
        notify('success', 'Circular extracted', `${extractedPosts.length > 1 ? extractedPosts.length + ' posts' : 'Details'} filled in. Compare with the PDF preview before saving.`);
      }
      const isMultiPost = extractedPosts.length > 1 && !prefill;
      const mergedEndDate = prefill?.endDate || ext.endDate || '';
      const extDeadline = assessCircularDeadline(mergedEndDate);
      const autoStatus: ApplicationStatus =
        extDeadline.state === 'over_72h'
          ? 'Past Deadline - Needs Setup'
          : extDeadline.state === 'grace_72h'
            ? 'Applied - Payment Pending'
            : 'Studying';
      const autoPayment: PaymentStatus =
        autoStatus === 'Applied - Payment Pending' ? 'Pending' : 'Unpaid';

      if (extDeadline.state === 'over_72h') {
        notify(
          'warning',
          'Deadline passed (72h+ ago)',
          `Closed ${extDeadline.elapsedLabel}. Switched away from Studying/Unpaid to "Past Deadline - Needs Setup" until you add User ID, Unpaid Copy & Password (setting Password marks Paid).`,
          14000
        );
      } else if (extDeadline.state === 'grace_72h') {
        notify(
          'warning',
          'Application deadline passed',
          `Closed ${extDeadline.elapsedLabel}. Cannot save in Studying — switched to "Applied - Payment Pending" (or pick Expired / Needs Setup).`,
          12000
        );
      }

      onSessionChange((prev) => ({
        ...prev,
        posts: extractedPosts,
        selectedPostIdx: prefill
          ? matchedPost
            ? extractedPosts.indexOf(matchedPost)
            : -1
          : isMultiPost
            ? -1
            : 0,
        checkedPostIndices: [],
        savedPostIndices: [],
        hasExtracted: true,
        draft: {
          ...prev.draft,
          organization: prefill?.organization || ext.organization || '',
          postName: prefill?.postName || (isMultiPost ? '' : ext.postName || ''),
          circularRef: prefill?.circularRef || ext.circularRef || '',
          grade:
            matchedPost?.grade ||
            (prefill && extractedPosts.length > 1 ? '' : isMultiPost ? '' : ext.grade || ''),
          salary:
            matchedPost?.salary ||
            (prefill && extractedPosts.length > 1 ? '' : isMultiPost ? '' : ext.salary || ''),
          vacancies: prefill?.vacancies || matchedPost?.vacancies || (isMultiPost ? '' : ext.vacancies || ''),
          startDate: prefill?.startDate || ext.startDate || '',
          endDate: mergedEndDate,
          qualifications:
            matchedPost?.qualifications ||
            (prefill && extractedPosts.length > 1 ? '' : isMultiPost ? '' : ext.qualifications || ''),
          ageLimit: prefill?.ageLimit || ext.ageLimit || '',
          applicationFee:
            matchedPost?.applicationFee ||
            (prefill && extractedPosts.length > 1 && !matchedPost ? '' : ext.applicationFee || ''),
          applyUrl:
            prefill?.applyUrl ||
            ext.applyUrl ||
            (mode === 'url' && !prefill ? pdfUrl.trim() : ''),
          notes: ext.admitCardHint || '',
          status:
            extDeadline.expired &&
            (prev.draft.status === 'Studying' ||
              (extDeadline.over72h && prev.draft.status === 'Applied - Payment Pending'))
              ? autoStatus
              : prev.draft.status,
          paymentStatus:
            extDeadline.expired &&
            (prev.draft.status === 'Studying' ||
              (extDeadline.over72h && prev.draft.status === 'Applied - Payment Pending'))
              ? autoPayment
              : prev.draft.paymentStatus,
        },
      }));
      if (mode !== 'text') setShowPreview(true);
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return;
      }
      setError(err?.message || 'Failed to extract circular details.');
      notifyError(err, 'Extraction failed', 'Failed to extract circular details.');
      if (err?.code === 'AI_SETUP' || err?.code === 'AI_KEY') onNeedAiSettings();
    } finally {
      abortControllerRef.current = null;
      setExtracting(false);
      setExtractStage('idle');
    }
  };

  const applyPostToDraft = (
    prevDraft: ExtractDraftState,
    post: ExtractedPostSummary
  ): ExtractDraftState => ({
    ...prevDraft,
    postName: post.postName || '',
    grade: post.grade || '',
    salary: post.salary || '',
    vacancies: post.vacancies || '',
    qualifications: post.qualifications || '',
    applicationFee: post.applicationFee || prevDraft.applicationFee,
  });

  const clearPostFromDraft = (prevDraft: ExtractDraftState): ExtractDraftState => ({
    ...prevDraft,
    postName: '',
    grade: '',
    salary: '',
    vacancies: '',
    qualifications: '',
  });

  const applyPostOption = (idx: number) => {
    const post = posts[idx];
    if (!post) return;
    onSessionChange((prev) => ({
      ...prev,
      selectedPostIdx: idx,
      draft: applyPostToDraft(prev.draft, post),
    }));
  };

  const toggleCheckPost = (idx: number) => {
    onSessionChange((prev) => {
      const exists = prev.checkedPostIndices.includes(idx);
      const nextChecked = exists
        ? prev.checkedPostIndices.filter((i) => i !== idx)
        : [...prev.checkedPostIndices, idx].sort((a, b) => a - b);

      if (!exists) {
        const post = prev.posts[idx];
        return {
          ...prev,
          checkedPostIndices: nextChecked,
          selectedPostIdx: idx,
          draft: post ? applyPostToDraft(prev.draft, post) : prev.draft,
        };
      }

      if (prev.selectedPostIdx === idx) {
        const fallbackIdx =
          nextChecked.length > 0 ? nextChecked[nextChecked.length - 1] : -1;
        const fallbackPost = fallbackIdx >= 0 ? prev.posts[fallbackIdx] : undefined;
        return {
          ...prev,
          checkedPostIndices: nextChecked,
          selectedPostIdx: fallbackIdx,
          draft: fallbackPost
            ? applyPostToDraft(prev.draft, fallbackPost)
            : clearPostFromDraft(prev.draft),
        };
      }

      return { ...prev, checkedPostIndices: nextChecked };
    });
  };

  const selectAllPosts = () => {
    onSessionChange((prev) => ({
      ...prev,
      checkedPostIndices: prev.posts.map((_, i) => i),
    }));
  };

  const selectUnsavedPosts = () => {
    onSessionChange((prev) => ({
      ...prev,
      checkedPostIndices: prev.posts
        .map((_, i) => i)
        .filter((i) => !prev.savedPostIndices.includes(i)),
    }));
  };

  const clearCheckedPosts = () => {
    onSessionChange((prev) => ({
      ...prev,
      checkedPostIndices: [],
      selectedPostIdx: -1,
      draft: clearPostFromDraft(prev.draft),
    }));
  };

  const buildJobRecord = (
    overrides?: Partial<
      Pick<
        JobRecord,
        'postName' | 'grade' | 'salary' | 'vacancies' | 'qualifications' | 'applicationFee'
      >
    >
  ): JobRecord => {
    const nowIso = new Date().toISOString();
    const normPwd = normalizePasswordValue(draft.password);
    const promoteFromSetup =
      draft.status === 'Past Deadline - Needs Setup' && Boolean(normPwd);
    const effectiveStatus: ApplicationStatus = promoteFromSetup
      ? 'Paid & Confirmed'
      : draft.status;
    const effectivePayment: PaymentStatus = promoteFromSetup
      ? 'Paid'
      : draft.status === 'Studying' ||
          draft.status === 'Expired' ||
          draft.status === 'Past Deadline - Needs Setup'
        ? 'Unpaid'
        : draft.paymentStatus;
    const lockPayment =
      effectiveStatus === 'Studying' || effectiveStatus === 'Expired';
    return {
      id: generateJobId(),
      organization: draft.organization.trim(),
      postName: (overrides?.postName ?? draft.postName).trim(),
      circularRef: draft.circularRef.trim(),
      grade: (overrides?.grade ?? draft.grade).trim(),
      salary: (overrides?.salary ?? draft.salary).trim(),
      vacancies: (overrides?.vacancies ?? draft.vacancies).trim(),
      startDate: draft.startDate.trim(),
      endDate: draft.endDate.trim(),
      qualifications: (overrides?.qualifications ?? draft.qualifications).trim(),
      ageLimit: draft.ageLimit.trim(),
      applicationFee: (overrides?.applicationFee ?? draft.applicationFee).trim(),
      applyUrl: draft.applyUrl.trim(),
      status: effectiveStatus,
      paymentStatus: effectivePayment,
      paymentRef: lockPayment ? '' : draft.paymentRef.trim(),
      userId: lockPayment ? '' : draft.userId.trim(),
      password: lockPayment ? '' : draft.password.trim(),
      notes: draft.notes.trim(),
      updatedAt: nowIso,
      appliedAt: '',
    };
  };

  const handleSaveSelectedBatch = () => {
    if (!checkedPostIndices.length) return;
    setError(null);
    const records: JobRecord[] = [];
    const validIndices: number[] = [];

    for (const idx of checkedPostIndices) {
      const post = posts[idx];
      if (!post) continue;
      // Preserve any live edits the user made for the currently loaded post
      if (idx === selectedPostIdx) {
        const name = (draft.postName || post.postName || '').trim();
        if (!name) continue;
        records.push(
          buildJobRecord({
            postName: name,
            grade: draft.grade,
            salary: draft.salary,
            vacancies: draft.vacancies,
            qualifications: draft.qualifications,
            applicationFee: draft.applicationFee,
          })
        );
      } else {
        const name = (post.postName || '').trim();
        if (!name) continue;
        const batchDl = assessCircularDeadline(draft.endDate);
        const batchOtherStatus: ApplicationStatus =
          draft.status === 'Expired'
            ? 'Expired'
            : batchDl.over72h
              ? 'Past Deadline - Needs Setup'
              : batchDl.expired
                ? 'Past Deadline - Needs Setup'
                : 'Studying';
        records.push({
          ...buildJobRecord({
            postName: name,
            grade: post.grade || '',
            salary: post.salary || '',
            vacancies: post.vacancies || '',
            qualifications: post.qualifications || '',
            applicationFee: post.applicationFee || '',
          }),
          // Never copy one post's manual User ID / payment onto other batch-selected posts
          status: batchOtherStatus,
          paymentStatus: 'Unpaid',
          paymentRef: '',
          userId: '',
          password: '',
          appliedAt: '',
        });
      }
      validIndices.push(idx);
    }

    if (!records.length) {
      setError('Selected positions do not have a valid post name.');
      notify('warning', 'Cannot save yet', 'The selected positions do not have a valid post name.');
      return;
    }

    onRequestSaveBatch(records, validIndices);
  };

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.postName.trim()) {
      setError('Post name is required before saving to Google Sheets.');
      notify('warning', 'Post name is required', 'Enter the Job Post Name before saving to Google Sheets.');
      return;
    }
    const dlCheck = assessCircularDeadline(draft.endDate);
    if (dlCheck.expired && draft.status === 'Studying') {
      setError(dlCheck.summary);
      notify('error', 'Deadline already over', dlCheck.summary);
      return;
    }
    if (dlCheck.over72h && draft.status === 'Applied - Payment Pending') {
      setError(dlCheck.summary);
      notify('error', '72h payment window closed', dlCheck.summary);
      return;
    }
    const isNeedsSetup = draft.status === 'Past Deadline - Needs Setup';
    const paidDraft = isPaidOrBeyondStage(draft.status, draft.paymentStatus);
    const normPwd = normalizePasswordValue(draft.password);
    if (paidDraft && !normPwd) {
      const msg = `Password / Key is required before saving as "${draft.status}" (Paid). You only receive the password after payment.`;
      setError(msg);
      notify('error', 'Password required for Paid', msg);
      return;
    }
    if (!paidDraft && normPwd && !isNeedsSetup) {
      const msg = 'Password / Key cannot be saved before payment is completed. Mark status as Paid first or clear the password.';
      setError(msg);
      notify('error', 'Password not allowed before Paid', msg);
      return;
    }
    setError(null);
    const record = buildJobRecord();
    const sourceIdx = hasExtracted
      ? posts.length > 0
        ? selectedPostIdx >= 0
          ? selectedPostIdx
          : undefined
        : 0
      : undefined;
    onRequestSave(record, sourceIdx);
  };

  const resetDraft = () => {
    autoLoadedUrlRef.current = '';
    if (fileInputRef.current) fileInputRef.current.value = '';
    setError(null);
    setPreviewError(null);
    replacePreviewBlob(null);
    onSessionChange(createEmptyExtractSession(''));
  };

  const openDatePicker = (ref: React.RefObject<HTMLInputElement | null>) => {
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

  const hasPreviewPane =
    mode !== 'text' && (Boolean(previewUrl) || previewLoading || Boolean(previewError));
  const isImagePreview = previewMime.startsWith('image/');
  const startDateNeedsCheck = hasExtracted && !isValidIsoDateOrDateTime(draft.startDate);
  const endDateNeedsCheck = hasExtracted && !isValidIsoDateOrDateTime(draft.endDate);
  const deadlineCheck = assessCircularDeadline(draft.endDate);
  const safeExternalPdfUrl = isSafeHttpUrl(pdfUrl.trim()) ? pdfUrl.trim() : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-600 to-indigo-500 text-white shadow-lg shadow-teal-600/30">
            <FileUp className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-xl font-bold tracking-tight text-slate-900">
              Extract circular details
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {govJobPrefill
                ? 'Gov Jobs already filled the known fields. Extract the circular PDF to add grade, salary, qualifications, and fee.'
                : 'Upload a circular PDF/image or paste a link — preview the original side by side so you can cross-check dates, salary, and details before saving.'}
            </p>
          </div>
        </div>

        {hasPreviewPane && (
          <button
            type="button"
            onClick={() => setShowPreview((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
          >
            {showPreview ? (
              <>
                <EyeOff className="h-3.5 w-3.5" />
                Hide PDF preview
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5" />
                Show PDF preview
              </>
            )}
          </button>
        )}
      </div>

      {/* Top: Source input bar */}
      <section className="rounded-2xl border border-slate-200 border-t-4 border-t-teal-500 bg-white p-5 shadow-lg shadow-slate-900/5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          <div className="lg:w-[300px] shrink-0">
            <div
              role="tablist"
              aria-label="Circular source type"
              className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'upload'}
                onClick={() => {
                  onSessionChange((prev) => ({ ...prev, mode: 'upload', govJobPrefill: null }));
                  setError(null);
                  setPreviewError(null);
                  if (selectedFile) handleSelectFile(selectedFile);
                  else replacePreviewBlob(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'upload'
                    ? 'bg-gradient-to-r from-teal-600 to-teal-500 text-white shadow-md shadow-teal-600/25'
                    : 'text-slate-600 hover:bg-white hover:text-slate-900'
                }`}
              >
                <FileUp className="h-3.5 w-3.5" />
                Upload PDF
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'url'}
                onClick={() => {
                  autoLoadedUrlRef.current = '';
                  onSessionChange((prev) => ({ ...prev, mode: 'url' }));
                  setError(null);
                  setPreviewError(null);
                  replacePreviewBlob(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'url'
                    ? 'bg-gradient-to-r from-teal-600 to-teal-500 text-white shadow-md shadow-teal-600/25'
                    : 'text-slate-600 hover:bg-white hover:text-slate-900'
                }`}
              >
                <Link2 className="h-3.5 w-3.5" />
                PDF Link
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'text'}
                onClick={() => {
                  onSessionChange((prev) => ({ ...prev, mode: 'text', govJobPrefill: null }));
                  setError(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'text'
                    ? 'bg-gradient-to-r from-teal-600 to-teal-500 text-white shadow-md shadow-teal-600/25'
                    : 'text-slate-600 hover:bg-white hover:text-slate-900'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                Paste Text
              </button>
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            {mode === 'upload' && (
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0] || null;
                    handleSelectFile(file);
                  }}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full items-center justify-between gap-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3.5 text-left transition-colors hover:border-teal-600 hover:bg-teal-50/40"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white text-teal-700 shadow-xs border border-slate-200">
                      <FileUp className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">
                        {selectedFile
                          ? selectedFile.name
                          : 'Choose circular PDF or image'}
                      </p>
                      <p className="text-xs text-slate-500">
                        {selectedFile
                          ? `${(selectedFile.size / 1024 / 1024).toFixed(2)} MB · Preview ready below`
                          : 'PDF, PNG, JPG, or WEBP up to 14 MB (English & Bangla circulars)'}
                      </p>
                    </div>
                  </div>
                  <span className="hidden sm:inline-block rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0">
                    {selectedFile ? 'Change file' : 'Browse'}
                  </span>
                </button>
              </div>
            )}

            {mode === 'url' && (
              <div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="url"
                    value={pdfUrl}
                    onChange={(e) => {
                      autoLoadedUrlRef.current = '';
                      const nextUrl = e.target.value;
                      onSessionChange((prev) => ({
                        ...prev,
                        pdfUrl: nextUrl,
                        govJobPrefill:
                          prev.govJobPrefill && nextUrl.trim() === prev.govJobPrefill.pdfUrl
                            ? prev.govJobPrefill
                            : null,
                      }));
                    }}
                    placeholder="https://example.gov.bd/circular-2026.pdf"
                    className="w-full flex-1 rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2.5 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                  <button
                    type="button"
                    disabled={previewLoading || !safeExternalPdfUrl}
                    onClick={() => void loadUrlPreview(pdfUrl)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {previewLoading ? 'Loading preview...' : 'Preview PDF'}
                  </button>
                </div>
                <p className="mt-1.5 text-xs text-slate-500">
                  Direct public PDF/image links load right beside the form so
                  you can double-check application dates.
                </p>
              </div>
            )}

            {mode === 'text' && (
              <textarea
                rows={4}
                value={rawText}
                onChange={(e) =>
                  onSessionChange((prev) => ({ ...prev, rawText: e.target.value }))
                }
                placeholder="Paste job circular text including post name, grade, salary scale, start/end dates, fee, and required qualifications..."
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2.5 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            )}

            {error && (
              <div role="alert" className="space-y-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
                <p className="font-medium">{error}</p>
                {mode === 'url' && (
                  <div className="flex flex-wrap items-center gap-2">
                    {safeExternalPdfUrl && (
                      <a
                        href={safeExternalPdfUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 py-1 font-medium text-red-900 hover:bg-red-100/60"
                      >
                        <ExternalLink className="h-3 w-3" />
                        Open PDF to download
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onSessionChange((prev) => ({ ...prev, mode: 'upload' }));
                        setError(null);
                      }}
                      className="inline-flex items-center gap-1 rounded-md bg-teal-700 px-2.5 py-1 font-medium text-white hover:bg-teal-800"
                    >
                      <FileUp className="h-3 w-3" />
                      Switch to Upload PDF
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={extracting}
                onClick={handleExtract}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-teal-700 to-teal-600 px-5 py-2.5 text-sm font-medium text-white shadow-xs transition-all hover:from-teal-800 hover:to-teal-700 disabled:opacity-60 whitespace-nowrap"
              >
                {extracting
                  ? extractStage === 'downloading'
                    ? 'Downloading PDF from portal...'
                    : 'Reading circular details...'
                  : 'Extract details'}
                {!extracting && <ArrowRight className="h-4 w-4" />}
              </button>
              {extracting && (
                <button
                  type="button"
                  onClick={handleCancelExtract}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                disabled={extracting}
                onClick={resetDraft}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5 text-slate-500" />
                {hasExtracted ? 'Clear extracted info' : 'Clear'}
              </button>
            </div>
          </div>
        </div>

        {/* Saved session persistence banner */}
        {savedPostIndices.length > 0 && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50/70 px-4 py-3">
            <div className="flex items-center gap-2 text-xs text-emerald-950">
              <CheckCheck className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>
                {posts.length > 1
                  ? `${savedPostIndices.length} of ${posts.length} extracted positions saved to Google Sheets. This list stays here until you clear it.`
                  : 'Saved to Google Sheets. This extracted circular stays available until you clear it.'}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onViewLedger}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-900 transition-colors hover:bg-emerald-100/60 whitespace-nowrap"
              >
                View in Ledger
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={resetDraft}
                className="rounded-md px-2.5 py-1.5 text-xs font-medium text-emerald-900/80 transition-colors hover:bg-emerald-100/60 hover:text-emerald-950 whitespace-nowrap"
              >
                Clear info
              </button>
            </div>
          </div>
        )}

        {/* Multi-post selector grid with multi-select checkboxes & batch save */}
        {posts.length > 1 && (
          <div className="mt-5 border-t border-slate-200 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="inline-flex items-center gap-2 text-sm font-bold text-slate-900">
                  <span className="rounded-full bg-gradient-to-r from-teal-600 to-indigo-500 px-2.5 py-0.5 text-xs font-bold text-white shadow-sm">
                    {posts.length}
                  </span>
                  positions found in this circular
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Check multiple positions to save together, or click a position title to review and edit it below.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 text-[11px]">
                  <button
                    type="button"
                    onClick={selectAllPosts}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 shadow-sm transition-all hover:-translate-y-0.5 hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800 whitespace-nowrap"
                  >
                    Select all
                  </button>
                  {savedPostIndices.length > 0 && savedPostIndices.length < posts.length && (
                    <button
                      type="button"
                      onClick={selectUnsavedPosts}
                      className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-teal-800 transition-colors hover:bg-teal-50 whitespace-nowrap"
                    >
                      Select unsaved ({posts.length - savedPostIndices.length})
                    </button>
                  )}
                  {checkedPostIndices.length > 0 && (
                    <button
                      type="button"
                      onClick={clearCheckedPosts}
                      className="rounded-md px-2 py-1.5 font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 whitespace-nowrap"
                    >
                      Clear selection
                    </button>
                  )}
                </div>

                {checkedPostIndices.length > 0 && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveSelectedBatch}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-teal-600 to-teal-500 px-4 py-2 text-xs font-bold text-white shadow-lg shadow-teal-600/30 transition-all hover:-translate-y-0.5 hover:shadow-xl hover:shadow-teal-600/40 disabled:opacity-60 whitespace-nowrap"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {saving
                      ? 'Saving...'
                      : `Save ${checkedPostIndices.length} selected to Sheet`}
                  </button>
                )}
              </div>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {posts.map((post, idx) => {
                const isChecked = checkedPostIndices.includes(idx);
                const isActive = selectedPostIdx === idx;
                const isSaved = savedPostIndices.includes(idx);

                return (
                  <div
                    key={`${post.postName}-${idx}`}
                    className={`group flex items-start gap-3 rounded-xl border-2 border-l-4 px-3.5 py-3 transition-all duration-200 hover:-translate-y-0.5 ${
                      isActive
                        ? 'border-teal-500 border-l-indigo-500 bg-gradient-to-br from-teal-50 to-indigo-50/70 shadow-lg shadow-teal-600/15'
                        : isChecked
                          ? 'border-teal-300 border-l-teal-500 bg-teal-50/60 shadow-md shadow-teal-600/10'
                          : isSaved
                            ? 'border-emerald-200 border-l-emerald-500 bg-gradient-to-br from-emerald-50/70 to-white hover:shadow-md'
                            : 'border-slate-200 border-l-slate-300 bg-white hover:border-teal-300 hover:border-l-teal-500 hover:shadow-lg hover:shadow-slate-900/10'
                    }`}
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isChecked}
                      aria-label={`Select ${post.postName}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleCheckPost(idx);
                      }}
                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 transition-all ${
                        isChecked
                          ? 'border-teal-600 bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-md shadow-teal-600/30'
                          : 'border-slate-300 bg-white hover:border-teal-500 hover:bg-teal-50'
                      }`}
                    >
                      {isChecked && <Check className="h-3 w-3 stroke-[3]" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => applyPostOption(idx)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="truncate text-xs font-semibold text-slate-900">
                          {post.serialNo ? (
                            <span className="mr-1.5 rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-500 font-tabular transition-colors group-hover:bg-teal-100 group-hover:text-teal-800">
                              #{post.serialNo}
                            </span>
                          ) : null}
                          {post.postName}
                        </p>
                        {isSaved ? (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-emerald-200 bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                            <Check className="h-2.5 w-2.5" />
                            Saved
                          </span>
                        ) : isActive ? (
                          <span className="shrink-0 rounded-full bg-gradient-to-r from-teal-600 to-indigo-500 px-2 py-0.5 text-[10px] font-bold text-white shadow-sm">
                            Editing
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500 font-tabular">
                        {[
                          post.grade,
                          post.salary,
                          post.vacancies
                            ? `${post.vacancies} ${post.vacancies === '1' ? 'post' : 'posts'}`
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'Details loaded'}
                      </p>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Main Split Workspace: Form + Side-by-Side Circular Preview */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Review & Save Form */}
        <form
          onSubmit={handleSaveSubmit}
          className={`rounded-2xl border border-slate-200 border-t-4 border-t-indigo-500 bg-white p-5 shadow-lg shadow-slate-900/5 sm:p-6 ${
            hasPreviewPane && showPreview ? 'xl:col-span-6' : 'xl:col-span-12'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-teal-500 text-white shadow-lg shadow-indigo-500/25">
                <Check className="h-4 w-4" />
              </span>
              <div>
              <h3 className="text-base font-bold text-slate-900">
                Review before saving to Google Sheet
              </h3>
              <p className="text-xs text-slate-500">
                {posts.length > 1 && selectedPostIdx >= 0 && posts[selectedPostIdx]
                  ? `Showing "${posts[selectedPostIdx].postName}" — verify details against the PDF preview before saving.`
                  : govJobPrefill
                    ? hasExtracted
                      ? 'Gov Jobs fields stayed filled. Check PDF-only details like grade, salary, qualifications, and fee before saving.'
                      : 'Known Gov Jobs fields are filled. Extract the PDF to complete grade, salary, qualifications, and fee.'
                    : posts.length > 1
                      ? 'Select or check any position above to load its details here.'
                      : hasExtracted
                        ? 'Double-check Start Date & End Date against the PDF preview before saving.'
                        : 'Extract a circular above or enter details manually.'}
              </p>
              </div>
            </div>
            {posts.length > 1 && selectedPostIdx >= 0 && posts[selectedPostIdx] && (
              <span className="rounded-full bg-gradient-to-r from-teal-600 to-indigo-500 px-3 py-1 text-[11px] font-bold text-white shadow-sm whitespace-nowrap">
                Selected: {selectedPostIdx + 1} / {posts.length}
              </span>
            )}
          </div>

          {posts.length > 1 && selectedPostIdx === -1 && !govJobPrefill && (
            <div className="mt-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-xs text-slate-600">
              No position selected yet. Check or click a job title from the{' '}
              <strong>{posts.length} extracted positions</strong> above to preview and edit its details in this form.
            </div>
          )}

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block sm:col-span-2">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Organization / Ministry / Company
              </span>
              <input
                type="text"
                value={draft.organization}
                onChange={(e) => updateDraft({ ...draft, organization: e.target.value })}
                placeholder="e.g., Bangladesh Bank / Directorate of Secondary Education"
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </label>

            <label className="block sm:col-span-2">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Job Post Name *
              </span>
              <input
                type="text"
                required
                value={draft.postName}
                onChange={(e) => updateDraft({ ...draft, postName: e.target.value })}
                placeholder="e.g., Assistant Programmer"
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </label>

            {/* Start Date & Time with datetime-local picker & verification warning */}
            <div className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Application Start (Date &amp; Time · BST)
              </span>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={draft.startDate}
                  onChange={(e) => updateDraft({ ...draft, startDate: e.target.value })}
                  placeholder="YYYY-MM-DD HH:mm"
                  className={`w-full rounded-xl border-2 px-3 py-2 pr-9 font-mono text-xs text-slate-900 font-tabular focus:outline-none focus:ring-2 ${
                    startDateNeedsCheck
                      ? 'border-amber-400 bg-amber-50/40 focus:border-amber-600 focus:ring-amber-500/20'
                      : 'border-slate-200 focus:border-teal-500 focus:ring-teal-500/20'
                  }`}
                />
                <input
                  ref={startDatePickerRef}
                  type="datetime-local"
                  value={toDatetimeLocalValue(draft.startDate)}
                  onChange={(e) => {
                    const nextVal = fromDatetimeLocalValue(e.target.value);
                    if (nextVal) {
                      updateDraft({ ...draft, startDate: nextVal });
                    }
                  }}
                  tabIndex={-1}
                  aria-hidden="true"
                  className="pointer-events-none absolute right-2 h-5 w-5 opacity-0"
                />
                <button
                  type="button"
                  onClick={() => openDatePicker(startDatePickerRef)}
                  title="Pick start date & time (BST)"
                  className="absolute right-2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-teal-700"
                >
                  <Calendar className="h-3.5 w-3.5" />
                </button>
              </div>
              {startDateNeedsCheck ? (
                <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-amber-800">
                  <AlertCircle className="h-3 w-3 shrink-0" />
                  Verify start date &amp; time in the PDF preview
                </p>
              ) : (() => {
                const parsed = parseScheduleDateTime(draft.startDate);
                if (!parsed) return null;
                return (
                  <p className="mt-1 text-[11px] text-slate-500">
                    {parsed.hasTime && parsed.time
                      ? `${formatTime12h(parsed.time)} BST`
                      : 'Date only — add 24h time if printed (e.g. 20:00)'}
                  </p>
                );
              })()}
            </div>

            {/* End Date & Time with datetime-local picker, expired red alert & verification warning */}
            <div className="block">
              <span className="mb-1.5 flex flex-wrap items-center justify-between gap-1 text-xs font-semibold text-slate-700">
                <span>Application Deadline (Date &amp; Time · BST)</span>
                {deadlineCheck.expired && (
                  <span className="rounded bg-red-700 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                    {deadlineCheck.over72h ? 'Date & 72h Over' : 'Deadline Over'}
                  </span>
                )}
              </span>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={draft.endDate}
                  onChange={(e) => {
                    const nextEnd = e.target.value;
                    const nextDl = assessCircularDeadline(nextEnd);
                    updateDraft((prev) => {
                      let nextStatus = prev.status;
                      let nextPayment = prev.paymentStatus;
                      if (nextDl.over72h && (prev.status === 'Studying' || prev.status === 'Applied - Payment Pending')) {
                        nextStatus = 'Past Deadline - Needs Setup';
                        nextPayment = 'Unpaid';
                      } else if (nextDl.state === 'grace_72h' && prev.status === 'Studying') {
                        nextStatus = 'Applied - Payment Pending';
                        nextPayment = 'Pending';
                      }
                      return {
                        ...prev,
                        endDate: nextEnd,
                        status: nextStatus,
                        paymentStatus: nextPayment,
                      };
                    });
                  }}
                  placeholder="YYYY-MM-DD HH:mm"
                  className={`w-full rounded-xl border-2 px-3 py-2 pr-9 font-mono text-xs font-tabular focus:outline-none focus:ring-2 ${
                    deadlineCheck.expired
                      ? 'border-red-500 bg-red-50/70 font-semibold text-red-950 focus:border-red-700 focus:ring-red-600/20'
                      : endDateNeedsCheck
                        ? 'border-amber-400 bg-amber-50/40 text-slate-900 focus:border-amber-600 focus:ring-amber-500/20'
                        : 'border-slate-200 text-slate-900 focus:border-teal-500 focus:ring-teal-500/20'
                  }`}
                />
                <input
                  ref={endDatePickerRef}
                  type="datetime-local"
                  value={toDatetimeLocalValue(draft.endDate)}
                  onChange={(e) => {
                    const nextVal = fromDatetimeLocalValue(e.target.value);
                    if (nextVal) {
                      const nextDl = assessCircularDeadline(nextVal);
                      updateDraft((prev) => ({
                        ...prev,
                        endDate: nextVal,
                        status:
                          nextDl.over72h && (prev.status === 'Studying' || prev.status === 'Applied - Payment Pending')
                            ? 'Past Deadline - Needs Setup'
                            : nextDl.state === 'grace_72h' && prev.status === 'Studying'
                              ? 'Applied - Payment Pending'
                              : prev.status,
                        paymentStatus:
                          nextDl.over72h && (prev.status === 'Studying' || prev.status === 'Applied - Payment Pending')
                            ? 'Unpaid'
                            : nextDl.state === 'grace_72h' && prev.status === 'Studying'
                              ? 'Pending'
                              : prev.paymentStatus,
                      }));
                    }
                  }}
                  tabIndex={-1}
                  aria-hidden="true"
                  className="pointer-events-none absolute right-2 h-5 w-5 opacity-0"
                />
                <button
                  type="button"
                  onClick={() => openDatePicker(endDatePickerRef)}
                  title="Pick deadline date & time (BST)"
                  className={`absolute right-2 rounded p-1 hover:bg-slate-100 ${
                    deadlineCheck.expired ? 'text-red-700 hover:bg-red-100' : 'text-slate-400 hover:text-teal-700'
                  }`}
                >
                  <Calendar className="h-3.5 w-3.5" />
                </button>
              </div>
              {deadlineCheck.expired ? (
                <p className="mt-1.5 flex items-start gap-1 text-[11px] font-medium leading-snug text-red-700">
                  <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{deadlineCheck.summary}</span>
                </p>
              ) : endDateNeedsCheck ? (
                <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-amber-800">
                  <AlertCircle className="h-3 w-3 shrink-0" />
                  Verify deadline date &amp; time in the PDF preview
                </p>
              ) : (() => {
                const parsed = parseScheduleDateTime(draft.endDate);
                if (!parsed) return null;
                return (
                  <p className="mt-1 text-[11px] text-slate-500">
                    {parsed.hasTime && parsed.time
                      ? `${formatTime12h(parsed.time)} BST`
                      : 'Date only — add 24h time if printed (e.g. 20:00)'}
                  </p>
                );
              })()}
            </div>

            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Grade
              </span>
              <input
                type="text"
                value={draft.grade}
                onChange={(e) => updateDraft({ ...draft, grade: e.target.value })}
                placeholder="e.g., Grade-9"
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Salary Scale / Pay
              </span>
              <input
                type="text"
                value={draft.salary}
                onChange={(e) => updateDraft({ ...draft, salary: e.target.value })}
                placeholder="e.g., BDT 22,000 - 53,060"
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 font-tabular focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Circular Ref / Memo No
              </span>
              <input
                type="text"
                value={draft.circularRef}
                onChange={(e) => updateDraft({ ...draft, circularRef: e.target.value })}
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Vacancies / Posts
              </span>
              <input
                type="text"
                value={draft.vacancies}
                onChange={(e) => updateDraft({ ...draft, vacancies: e.target.value })}
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 font-tabular focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </label>

            <label className="block sm:col-span-2">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Required Qualifications
              </span>
              <textarea
                rows={2}
                value={draft.qualifications}
                onChange={(e) => updateDraft({ ...draft, qualifications: e.target.value })}
                placeholder="Degree, CGPA, skills, and experience requirements..."
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Application Fee &amp; Method
              </span>
              <input
                type="text"
                value={draft.applicationFee}
                onChange={(e) => updateDraft({ ...draft, applicationFee: e.target.value })}
                placeholder="e.g., BDT 223 via Teletalk SMS"
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Age Limit
              </span>
              <input
                type="text"
                value={draft.ageLimit}
                onChange={(e) => updateDraft({ ...draft, ageLimit: e.target.value })}
                placeholder="e.g., 18-30 years"
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </label>

            <label className="block sm:col-span-2">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Online Apply / Portal URL
              </span>
              <input
                type="url"
                value={draft.applyUrl}
                onChange={(e) => updateDraft({ ...draft, applyUrl: e.target.value })}
                placeholder="https://..."
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </label>
          </div>

          <div className="mt-6 rounded-xl border border-slate-200 bg-gradient-to-br from-slate-50 to-teal-50/40 p-4">
            <p className="mb-3 text-[11px] font-bold uppercase tracking-wider text-teal-700">
              Status &amp; credentials
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block sm:col-span-2">
                <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                  Initial Application Status
                </span>
                <select
                  value={draft.status}
                  onChange={(e) => {
                    const nextStatus = e.target.value as ApplicationStatus;
                    updateDraft((prev) => ({
                      ...prev,
                      status: nextStatus,
                      paymentStatus:
                        nextStatus === 'Studying' || nextStatus === 'Past Deadline - Needs Setup' || nextStatus === 'Expired'
                          ? 'Unpaid'
                          : nextStatus === 'Applied - Payment Pending'
                            ? 'Pending'
                            : nextStatus === 'Paid & Confirmed' ||
                                nextStatus === 'Admit Card Ready'
                              ? 'Paid'
                              : prev.paymentStatus,
                    }));
                  }}
                  className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                >
                  {APPLICATION_STATUSES.map((s) => {
                    const blockedStudying = s === 'Studying' && deadlineCheck.expired;
                    const blockedUnpaid = s === 'Applied - Payment Pending' && deadlineCheck.over72h;
                    return (
                      <option key={s} value={s} disabled={blockedStudying || blockedUnpaid}>
                        {s}
                        {blockedStudying ? ' (blocked — deadline passed)' : ''}
                        {blockedUnpaid ? ' (blocked — 72h payment passed)' : ''}
                      </option>
                    );
                  })}
                </select>
              </label>

              {draft.status === 'Studying' ? (
                <p className="sm:col-span-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
                  Saving in <strong>Studying</strong> stage — payment status,
                  72-hour alert timer, User ID, and password stay hidden until
                  you mark it as applied.
                </p>
              ) : draft.status !== 'Expired' ? (
                <>
                  {draft.status === 'Past Deadline - Needs Setup' && (
                    <p className="sm:col-span-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs leading-relaxed text-rose-950">
                      Saved in the separate <strong>Needs Setup</strong> tracking section until you upload your Applicant Copy, enter User ID, and set Password. <strong>Setting a Password / Key automatically marks this job as Paid &amp; Confirmed.</strong>
                    </p>
                  )}

                  {draft.status !== 'Past Deadline - Needs Setup' && (
                    <label className="block sm:col-span-2">
                      <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                        Payment Status
                      </span>
                      <select
                        value={draft.paymentStatus}
                        onChange={(e) =>
                          updateDraft({
                            ...draft,
                            paymentStatus: e.target.value as PaymentStatus,
                          })
                        }
                        className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                      >
                        {PAYMENT_STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      User ID (for admit card)
                    </span>
                    <input
                      type="text"
                      value={draft.userId}
                      onChange={(e) => updateDraft({ ...draft, userId: e.target.value })}
                      placeholder="Optional — update after applying"
                      className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </label>

                  {(() => {
                    const isNeedsSetup = draft.status === 'Past Deadline - Needs Setup';
                    const paidDraft = isPaidOrBeyondStage(draft.status, draft.paymentStatus);
                    const normPwd = normalizePasswordValue(draft.password);
                    const missingPwd = paidDraft && !normPwd;
                    const earlyPwd = !paidDraft && !isNeedsSetup && Boolean(normPwd);
                    const lockPwd = !paidDraft && !isNeedsSetup && !draft.password.trim();
                    return (
                      <label className="block">
                        <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                          {isNeedsSetup
                            ? 'Password / Key (marks Paid if set)'
                            : paidDraft
                              ? 'Password / Key * (required for Paid)'
                              : 'Password / Key (after payment only)'}
                        </span>
                        <input
                          type="text"
                          value={draft.password}
                          disabled={lockPwd}
                          required={paidDraft}
                          onChange={(e) => updateDraft({ ...draft, password: e.target.value })}
                          placeholder={
                            isNeedsSetup
                              ? 'Optional — enter if already paid'
                              : paidDraft
                                ? 'Enter post-payment password'
                                : 'Issued only after payment'
                          }
                          className={`w-full rounded-xl border-2 px-3 py-2 font-mono text-xs focus:outline-none focus:ring-2 ${
                            lockPwd
                              ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
                              : missingPwd || earlyPwd
                                ? 'border-red-400 bg-red-50/40 text-slate-900 focus:border-red-600 focus:ring-red-600/15'
                                : 'border-slate-200 bg-white text-slate-900 focus:border-teal-500 focus:ring-teal-500/20'
                          }`}
                        />
                        {isNeedsSetup && normPwd && (
                          <span className="mt-1 block text-[11px] font-medium text-emerald-700">
                            Will save as Paid &amp; Confirmed.
                          </span>
                        )}
                        {!paidDraft && !isNeedsSetup && !earlyPwd && (
                          <span className="mt-1 block text-[11px] text-slate-500">
                            Unlocks once status/payment is Paid.
                          </span>
                        )}
                        {missingPwd && (
                          <span className="mt-1 block text-[11px] text-red-700">
                            Required before saving Paid / Admit Card status.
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
                </>
              ) : null}
            </div>
          </div>

          <div className="mt-6 flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="submit"
              disabled={saving || !draft.postName.trim()}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-teal-500 px-6 py-3 text-sm font-bold text-white shadow-lg shadow-teal-600/30 transition-all hover:-translate-y-0.5 hover:shadow-xl hover:shadow-teal-600/40 disabled:opacity-60 whitespace-nowrap"
            >
              <Check className="h-4 w-4" />
              {saving ? 'Saving...' : 'Save to Google Sheet'}
            </button>
          </div>
        </form>

        {/* Side-by-Side PDF / Image Preview Pane */}
        {hasPreviewPane && showPreview && (
          <aside className="xl:col-span-6">
            <div className="sticky top-20 overflow-hidden rounded-2xl border border-slate-200 border-t-4 border-t-teal-500 bg-white shadow-lg shadow-slate-900/5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-gradient-to-r from-teal-50/70 to-indigo-50/50 px-4 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-slate-900">
                    Original circular preview
                  </p>
                  {previewTitle && (
                    <p className="truncate font-mono text-[11px] text-slate-500">
                      {previewTitle}
                      {previewPageCount > 0 ? ` · ${previewPageCount} page${previewPageCount > 1 ? 's' : ''}` : ''}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {!isImagePreview && previewUrl && (
                    <div
                      role="group"
                      aria-label="PDF viewer mode"
                      className="inline-flex h-7 items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[11px]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setPdfViewerMode('canvas');
                          setImageZoomed(false);
                        }}
                        className={`rounded px-2 py-0.5 font-medium transition-colors ${
                          pdfViewerMode === 'canvas'
                            ? 'bg-white text-teal-800 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Canvas
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPdfViewerMode('native');
                          setImageZoomed(false);
                        }}
                        className={`rounded px-2 py-0.5 font-medium transition-colors ${
                          pdfViewerMode === 'native'
                            ? 'bg-white text-teal-800 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Browser
                      </button>
                    </div>
                  )}
                  {previewUrl && (isImagePreview || pdfViewerMode === 'canvas') && (
                    <button
                      type="button"
                      onClick={() => setImageZoomed((z) => !z)}
                      title={imageZoomed ? 'Fit width' : 'Zoom in'}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                    >
                      {imageZoomed ? (
                        <ZoomOut className="h-3.5 w-3.5" />
                      ) : (
                        <ZoomIn className="h-3.5 w-3.5" />
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setExpandedPreview((e) => !e)}
                    title={expandedPreview ? 'Compact height' : 'Taller view'}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  >
                    {expandedPreview ? (
                      <Minimize2 className="h-3.5 w-3.5" />
                    ) : (
                      <Maximize2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {safeExternalPdfUrl ? (
                    <a
                      href={safeExternalPdfUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open original circular in a new tab"
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-teal-800 hover:bg-slate-100"
                    >
                      <ExternalLink className="h-3 w-3" />
                      Open
                    </a>
                  ) : previewUrl ? (
                    <a
                      href={previewUrl}
                      download={previewTitle || 'circular.pdf'}
                      title="Download this circular file"
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-teal-800 hover:bg-slate-100"
                    >
                      <Download className="h-3 w-3" />
                      Download
                    </a>
                  ) : null}
                </div>
              </div>

              <div
                className={`w-full overflow-auto bg-slate-100 transition-all ${
                  expandedPreview ? 'h-[820px]' : 'h-[620px]'
                }`}
              >
                {previewLoading ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-slate-500">
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-teal-700" />
                    <span>Loading circular preview for cross-checking...</span>
                  </div>
                ) : previewError ? (
                  <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                    <AlertCircle className="h-6 w-6 text-amber-600" />
                    <p className="max-w-sm text-xs leading-relaxed text-slate-600">
                      {previewError}
                    </p>
                    {safeExternalPdfUrl && (
                      <a
                        href={safeExternalPdfUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800"
                      >
                        Open original PDF in new tab
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                ) : previewUrl && isImagePreview ? (
                  <div className="flex min-h-full items-start justify-center p-3">
                    <img
                      src={previewUrl}
                      alt={previewTitle || 'Circular preview'}
                      className={`rounded border border-slate-200 bg-white shadow-xs transition-all ${
                        imageZoomed ? 'w-[150%] max-w-none' : 'w-full h-auto'
                      }`}
                    />
                  </div>
                ) : previewUrl && pdfViewerMode === 'native' ? (
                  <iframe
                    src={previewUrl}
                    title={previewTitle || 'Circular PDF preview'}
                    className="h-full w-full border-0 bg-white"
                  />
                ) : previewUrl || previewBytes ? (
                  <PdfCanvasViewer
                    data={previewBytes}
                    url={previewUrl}
                    zoom={imageZoomed ? 1.5 : 1}
                    externalUrl={safeExternalPdfUrl}
                    onPageCount={setPreviewPageCount}
                    onRetry={mode === 'url' && safeExternalPdfUrl ? () => void loadUrlPreview(pdfUrl) : undefined}
                    onSwitchToNative={previewUrl ? () => setPdfViewerMode('native') : undefined}
                  />
                ) : null}
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
