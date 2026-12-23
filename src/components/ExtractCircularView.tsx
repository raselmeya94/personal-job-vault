import { useRef, useState } from 'react';
import { FileUp, Link2, FileText, ArrowRight, Check } from 'lucide-react';
import {
  APPLICATION_STATUSES,
  PAYMENT_STATUSES,
  type ApplicationStatus,
  type ExtractedCircular,
  type ExtractedPostSummary,
  type JobRecord,
  type PaymentStatus,
} from '../types';
import { generateJobId } from '../lib/googleSheets';

interface ExtractCircularViewProps {
  token: string;
  saving: boolean;
  initialPdfUrl?: string;
  onRequestSave: (record: JobRecord) => void;
  onAuthExpired: () => void;
}

type InputMode = 'upload' | 'url' | 'text';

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

export function ExtractCircularView({
  token,
  saving,
  initialPdfUrl = '',
  onRequestSave,
  onAuthExpired,
}: ExtractCircularViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [mode, setMode] = useState<InputMode>(initialPdfUrl ? 'url' : 'upload');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pdfUrl, setPdfUrl] = useState(initialPdfUrl);
  const [rawText, setRawText] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [posts, setPosts] = useState<ExtractedPostSummary[]>([]);
  const [selectedPostIdx, setSelectedPostIdx] = useState(0);

  // Editable draft (starts empty; populated by extraction OR manual entry)
  const [draft, setDraft] = useState({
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
    status: 'Studying' as ApplicationStatus,
    paymentStatus: 'Unpaid' as PaymentStatus,
    paymentRef: '',
    userId: '',
    password: '',
    notes: '',
  });
  const [hasExtracted, setHasExtracted] = useState(false);

  const handleExtract = async () => {
    setError(null);
    let body: Record<string, string> = {};

    if (mode === 'upload') {
      if (!selectedFile) {
        setError('Please select a circular PDF or image file first.');
        return;
      }
      if (selectedFile.size > 14 * 1024 * 1024) {
        setError('File exceeds the 14 MB limit. Please upload a smaller PDF or image.');
        return;
      }
      const base64 = await readFileAsBase64(selectedFile);
      body = {
        pdfBase64: base64,
        mimeType: selectedFile.type || 'application/pdf',
      };
    } else if (mode === 'url') {
      if (!pdfUrl.trim() || !/^https?:\/\//i.test(pdfUrl.trim())) {
        setError('Please enter a valid PDF link starting with https:// or http://.');
        return;
      }
      body = { pdfUrl: pdfUrl.trim(), sourceUrl: pdfUrl.trim() };
    } else {
      if (rawText.trim().length < 20) {
        setError('Please paste at least a short paragraph of circular details.');
        return;
      }
      body = { rawText: rawText.trim() };
    }

    setExtracting(true);
    try {
      const res = await fetch('/api/extract-circular', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });

      if (res.status === 401) {
        onAuthExpired();
        return;
      }

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || 'Could not extract circular details.');
      }

      const ext = json.extracted as ExtractedCircular;
      setPosts(ext.additionalPosts || []);
      setSelectedPostIdx(0);
      setDraft((prev) => ({
        ...prev,
        organization: ext.organization || '',
        postName: ext.postName || '',
        circularRef: ext.circularRef || '',
        grade: ext.grade || '',
        salary: ext.salary || '',
        vacancies: ext.vacancies || '',
        startDate: ext.startDate || '',
        endDate: ext.endDate || '',
        qualifications: ext.qualifications || '',
        ageLimit: ext.ageLimit || '',
        applicationFee: ext.applicationFee || '',
        applyUrl: ext.applyUrl || (mode === 'url' ? pdfUrl.trim() : ''),
        notes: ext.admitCardHint || '',
      }));
      setHasExtracted(true);
    } catch (err: any) {
      setError(err?.message || 'Failed to extract circular details.');
    } finally {
      setExtracting(false);
    }
  };

  const applyPostOption = (idx: number) => {
    const post = posts[idx];
    if (!post) return;
    setSelectedPostIdx(idx);
    setDraft((prev) => ({
      ...prev,
      postName: post.postName || prev.postName,
      grade: post.grade || prev.grade,
      salary: post.salary || prev.salary,
      vacancies: post.vacancies || prev.vacancies,
      qualifications: post.qualifications || prev.qualifications,
      applicationFee: post.applicationFee || prev.applicationFee,
    }));
  };

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.postName.trim()) {
      setError('Post name is required before saving to Google Sheets.');
      return;
    }
    setError(null);
    const nowIso = new Date().toISOString();
    const record: JobRecord = {
      id: generateJobId(),
      organization: draft.organization.trim(),
      postName: draft.postName.trim(),
      circularRef: draft.circularRef.trim(),
      grade: draft.grade.trim(),
      salary: draft.salary.trim(),
      vacancies: draft.vacancies.trim(),
      startDate: draft.startDate.trim(),
      endDate: draft.endDate.trim(),
      qualifications: draft.qualifications.trim(),
      ageLimit: draft.ageLimit.trim(),
      applicationFee: draft.applicationFee.trim(),
      applyUrl: draft.applyUrl.trim(),
      status: draft.status,
      paymentStatus: draft.paymentStatus,
      paymentRef: draft.paymentRef.trim(),
      userId: draft.userId.trim(),
      password: draft.password.trim(),
      notes: draft.notes.trim(),
      updatedAt: nowIso,
      appliedAt:
        draft.status === 'Applied - Payment Pending' ||
        draft.status === 'Paid & Confirmed'
          ? nowIso
          : '',
    };
    onRequestSave(record);
  };

  const resetDraft = () => {
    setSelectedFile(null);
    setPdfUrl('');
    setRawText('');
    setPosts([]);
    setHasExtracted(false);
    setError(null);
    setDraft({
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
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold tracking-tight text-slate-900">
          Extract circular details
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Upload a government or private circular PDF/image, paste its PDF link,
          or drop in raw notice text to populate every column before saving to
          your Google Sheet.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Source Input Column */}
        <section className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5">
          <div
            role="tablist"
            aria-label="Circular source type"
            className="grid grid-cols-3 gap-1 rounded-md bg-slate-100 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'upload'}
              onClick={() => {
                setMode('upload');
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mode === 'upload'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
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
                setMode('url');
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mode === 'url'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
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
                setMode('text');
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mode === 'text'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              Paste Text
            </button>
          </div>

          <div className="mt-5">
            {mode === 'upload' && (
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0] || null;
                    setSelectedFile(file);
                    setError(null);
                  }}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full flex-col items-center justify-center rounded-md border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center transition-colors hover:border-teal-600 hover:bg-teal-50/40"
                >
                  <FileUp className="h-6 w-6 text-slate-400" />
                  <span className="mt-2.5 text-sm font-medium text-slate-800">
                    {selectedFile ? selectedFile.name : 'Choose circular PDF or image'}
                  </span>
                  <span className="mt-1 text-xs text-slate-500">
                    {selectedFile
                      ? `${(selectedFile.size / 1024 / 1024).toFixed(2)} MB · Ready to extract`
                      : 'Supports PDF, PNG, JPG, or WEBP up to 14 MB (English & Bangla circulars)'}
                  </span>
                </button>
              </div>
            )}

            {mode === 'url' && (
              <div>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-slate-700">
                    Direct public PDF or image URL
                  </span>
                  <input
                    type="url"
                    value={pdfUrl}
                    onChange={(e) => setPdfUrl(e.target.value)}
                    placeholder="https://example.gov.bd/circular-2026.pdf"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                  />
                </label>
                <p className="mt-2 text-xs leading-relaxed text-slate-500">
                  If a portal requires login or blocks direct downloads, save
                  the PDF and switch to the Upload PDF tab.
                </p>
              </div>
            )}

            {mode === 'text' && (
              <div>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-slate-700">
                    Circular text or job description
                  </span>
                  <textarea
                    rows={7}
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                    placeholder="Paste job circular text including post name, grade, salary scale, start/end dates, fee, and required qualifications..."
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                  />
                </label>
              </div>
            )}
          </div>

          {error && (
            <p role="alert" className="mt-3 text-xs font-medium text-red-700">
              {error}
            </p>
          )}

          <div className="mt-5 flex items-center gap-2.5">
            <button
              type="button"
              disabled={extracting}
              onClick={handleExtract}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-md bg-teal-700 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
            >
              {extracting ? 'Reading circular...' : 'Extract details'}
              {!extracting && <ArrowRight className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={resetDraft}
              className="rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Clear
            </button>
          </div>

          {posts.length > 1 && (
            <div className="mt-6 border-t border-slate-200 pt-4">
              <p className="text-xs font-semibold text-slate-800">
                {posts.length} positions found in this circular — pick one to load:
              </p>
              <div className="mt-2.5 divide-y divide-slate-200 rounded-md border border-slate-200">
                {posts.map((post, idx) => (
                  <button
                    key={`${post.postName}-${idx}`}
                    type="button"
                    onClick={() => applyPostOption(idx)}
                    className={`flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left transition-colors ${
                      selectedPostIdx === idx
                        ? 'bg-teal-50/70'
                        : 'bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-900">
                        {post.postName}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] text-slate-500 font-tabular">
                        {[post.grade, post.salary, post.vacancies ? `${post.vacancies} posts` : '']
                          .filter(Boolean)
                          .join(' · ') || 'Details loaded'}
                      </p>
                    </div>
                    {selectedPostIdx === idx && (
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-700" />
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Review & Save Form */}
        <form
          onSubmit={handleSaveSubmit}
          className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Review before saving to Google Sheet
              </h3>
              <p className="text-xs text-slate-500">
                {hasExtracted
                  ? 'Extracted fields ready — verify dates and post details before saving.'
                  : 'Extract a circular on the left or enter details manually.'}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Organization / Ministry / Company
              </span>
              <input
                type="text"
                value={draft.organization}
                onChange={(e) => setDraft({ ...draft, organization: e.target.value })}
                placeholder="e.g., Bangladesh Bank / Directorate of Secondary Education"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Job Post Name *
              </span>
              <input
                type="text"
                required
                value={draft.postName}
                onChange={(e) => setDraft({ ...draft, postName: e.target.value })}
                placeholder="e.g., Assistant Programmer"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Grade
              </span>
              <input
                type="text"
                value={draft.grade}
                onChange={(e) => setDraft({ ...draft, grade: e.target.value })}
                placeholder="e.g., Grade-9"
                className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Salary Scale / Pay
              </span>
              <input
                type="text"
                value={draft.salary}
                onChange={(e) => setDraft({ ...draft, salary: e.target.value })}
                placeholder="e.g., BDT 22,000 - 53,060"
                className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 font-tabular focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Application Start Date
              </span>
              <input
                type="text"
                value={draft.startDate}
                onChange={(e) => setDraft({ ...draft, startDate: e.target.value })}
                placeholder="YYYY-MM-DD"
                className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 font-tabular focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Application End Date (Deadline)
              </span>
              <input
                type="text"
                value={draft.endDate}
                onChange={(e) => setDraft({ ...draft, endDate: e.target.value })}
                placeholder="YYYY-MM-DD"
                className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 font-tabular focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Circular Ref / Memo No
              </span>
              <input
                type="text"
                value={draft.circularRef}
                onChange={(e) => setDraft({ ...draft, circularRef: e.target.value })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Vacancies / Posts
              </span>
              <input
                type="text"
                value={draft.vacancies}
                onChange={(e) => setDraft({ ...draft, vacancies: e.target.value })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 font-tabular focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Required Qualifications
              </span>
              <textarea
                rows={2}
                value={draft.qualifications}
                onChange={(e) => setDraft({ ...draft, qualifications: e.target.value })}
                placeholder="Degree, CGPA, skills, and experience requirements..."
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Application Fee &amp; Method
              </span>
              <input
                type="text"
                value={draft.applicationFee}
                onChange={(e) => setDraft({ ...draft, applicationFee: e.target.value })}
                placeholder="e.g., BDT 223 via Teletalk SMS"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Age Limit
              </span>
              <input
                type="text"
                value={draft.ageLimit}
                onChange={(e) => setDraft({ ...draft, ageLimit: e.target.value })}
                placeholder="e.g., 18-30 years"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Online Apply / Portal URL
              </span>
              <input
                type="url"
                value={draft.applyUrl}
                onChange={(e) => setDraft({ ...draft, applyUrl: e.target.value })}
                placeholder="https://..."
                className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>
          </div>

          <div className="mt-5 border-t border-slate-200 pt-4">
            <p className="text-xs font-semibold text-slate-800">
              Application &amp; admit-card tracking (update now or after payment)
            </p>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-700">
                  Application Status
                </span>
                <select
                  value={draft.status}
                  onChange={(e) =>
                    setDraft({ ...draft, status: e.target.value as ApplicationStatus })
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
                  value={draft.paymentStatus}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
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

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-700">
                  User ID (for admit card)
                </span>
                <input
                  type="text"
                  value={draft.userId}
                  onChange={(e) => setDraft({ ...draft, userId: e.target.value })}
                  placeholder="Optional — update after applying"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                />
              </label>

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-700">
                  Password / Key (for admit card)
                </span>
                <input
                  type="text"
                  value={draft.password}
                  onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                  placeholder="Optional — update after payment"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                />
              </label>
            </div>
          </div>

          <div className="mt-6 flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="submit"
              disabled={saving || !draft.postName.trim()}
              className="rounded-md bg-teal-700 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
            >
              {saving ? 'Saving...' : 'Save to Google Sheet'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
