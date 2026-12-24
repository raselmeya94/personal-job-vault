import { useState } from 'react';
import {
  ArrowRight,
  Clock,
  FileSpreadsheet,
  FolderOpen,
  Link2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { SpreadsheetSummary } from '../types';
import { extractSpreadsheetIdFromInput } from '../lib/googleSheets';

interface SheetConnectorProps {
  spreadsheets: SpreadsheetSummary[];
  loading: boolean;
  busy: boolean;
  error: string | null;
  onRefresh: () => void;
  onCreateNew: (title: string) => void;
  onSelectExisting: (spreadsheetId: string) => void;
}

export function SheetConnector({
  spreadsheets,
  loading,
  busy,
  error,
  onRefresh,
  onCreateNew,
  onSelectExisting,
}: SheetConnectorProps) {
  const [newTitle, setNewTitle] = useState('Personal Job Vault');
  const [sheetUrlOrId, setSheetUrlOrId] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);

  const handleConnectUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const id = extractSpreadsheetIdFromInput(sheetUrlOrId);
    if (!id) {
      setInputError('Paste a valid Google Sheets URL or Spreadsheet ID.');
      return;
    }
    setInputError(null);
    onSelectExisting(id);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-8 py-4 sm:py-6">
      {/* Gradient Hero Card */}
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-teal-700 via-teal-600 to-indigo-600 px-6 py-8 text-white shadow-[0_24px_60px_-28px_rgba(13,148,136,0.9)] sm:px-9 sm:py-10">
        <div className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full bg-white/10 blur-2xl" />
        <div className="pointer-events-none absolute -bottom-24 left-1/3 h-56 w-56 rounded-full bg-indigo-300/20 blur-3xl" />
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(rgba(255,255,255,0.12)_1px,transparent_1px)] [background-size:18px_18px] opacity-40" />

        <div className="relative max-w-2xl">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold text-teal-50 ring-1 ring-white/25 backdrop-blur">
            <Sparkles className="h-3.5 w-3.5 text-emerald-200" />
            Step 1 · Choose your Google Sheet
          </span>
          <h1 className="mt-3.5 text-2xl font-extrabold tracking-tight sm:text-4xl">
            Connect your Job Vault spreadsheet
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-teal-50/90 sm:text-[15px]">
            Every extracted job circular, 72-hour payment countdown, User ID, password, and autofill profile lives directly inside your own Google Sheet — private to your Google Drive.
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 font-medium ring-1 ring-white/20">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-200" />
              100% in your Google Drive
            </span>
            <span className="rounded-full bg-white/15 px-3 py-1 font-mono ring-1 ring-white/20">
              Tabs: Applications · AutofillProfile
            </span>
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-red-200 bg-red-50 px-5 py-3.5 text-sm font-medium text-red-800 shadow-sm"
        >
          {error}
        </div>
      )}

      {/* Two Action Cards: Create New vs Connect Existing */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {/* Card 1: Create New */}
        <div className="group relative flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-6 sm:p-7 transition-all duration-200 hover:-translate-y-0.5 hover:border-teal-300">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-teal-500 via-emerald-400 to-teal-600" />
          <div>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-600 to-emerald-500 text-white shadow-md shadow-teal-500/25">
                  <FileSpreadsheet className="h-5 w-5" />
                </span>
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Create a new Vault Sheet
                  </h2>
                  <p className="text-xs text-slate-500">Ready in one click</p>
                </div>
              </div>
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-200 shrink-0">
                Recommended
              </span>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-slate-600">
              Creates a pre-formatted Google Sheet in your Drive with{' '}
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-medium text-slate-800">
                Applications
              </span>{' '}
              and{' '}
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-medium text-slate-800">
                AutofillProfile
              </span>{' '}
              tabs.
            </p>
          </div>

          <div className="mt-6 space-y-3.5">
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Spreadsheet title
              </span>
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Personal Job Vault"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-600 focus:bg-white focus:outline-none focus:ring-4 focus:ring-teal-600/10"
              />
            </label>
            <button
              type="button"
              disabled={busy || !newTitle.trim()}
              onClick={() => onCreateNew(newTitle.trim())}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-60"
            >
              <Plus className="h-4 w-4" />
              {busy ? 'Creating sheet...' : 'Create Google Sheet'}
            </button>
          </div>
        </div>

        {/* Card 2: Connect by URL / ID */}
        <div className="group relative flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-6 sm:p-7 transition-all duration-200 hover:-translate-y-0.5 hover:border-indigo-300">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-indigo-500 via-sky-500 to-teal-500" />
          <div>
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-sky-500 text-white shadow-md shadow-indigo-500/25">
                <Link2 className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Connect by link or ID
                </h2>
                <p className="text-xs text-slate-500">Use an existing spreadsheet</p>
              </div>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-slate-600">
              Already have a JobVault sheet (for example from another device)? Paste its full Google Sheets link or Spreadsheet ID below.
            </p>
          </div>

          <form onSubmit={handleConnectUrl} className="mt-6 space-y-3.5">
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                Google Sheet URL or ID
              </span>
              <input
                type="text"
                value={sheetUrlOrId}
                onChange={(e) => {
                  setSheetUrlOrId(e.target.value);
                  if (inputError) setInputError(null);
                }}
                placeholder="https://docs.google.com/spreadsheets/d/..."
                className={`w-full rounded-xl border px-3.5 py-2.5 font-mono text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-4 ${
                  inputError
                    ? 'border-red-400 bg-red-50/40 focus:border-red-600 focus:ring-red-600/10'
                    : 'border-slate-200 bg-slate-50/60 focus:border-indigo-600 focus:ring-indigo-600/10'
                }`}
              />
            </label>
            {inputError && (
              <p className="text-xs font-semibold text-red-700">{inputError}</p>
            )}
            <button
              type="submit"
              disabled={busy || !sheetUrlOrId.trim()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
            >
              Connect existing sheet
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>

      {/* Previously Created Vault Spreadsheets */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-6 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200/80 pb-4">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-slate-700 to-slate-500 text-white shadow-sm">
              <FolderOpen className="h-5 w-5" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-slate-900">
                  Your JobVault spreadsheets
                </h3>
                {!loading && spreadsheets.length > 0 && (
                  <span className="rounded-full bg-teal-50 px-2 py-0.5 font-mono text-xs font-bold text-teal-800 ring-1 ring-teal-200 font-tabular">
                    {spreadsheets.length}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">
                Spreadsheets previously created with JobVault in your Google Drive.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading || busy}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:border-teal-300 hover:bg-white hover:text-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-teal-700' : ''}`} />
            Refresh list
          </button>
        </div>

        {loading ? (
          <div className="mt-4 space-y-2.5">
            {[0, 1].map((i) => (
              <div
                key={i}
                className="h-16 animate-pulse rounded-xl border border-slate-200/70 bg-slate-100/80"
              />
            ))}
          </div>
        ) : spreadsheets.length === 0 ? (
          <div className="mt-5 flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-6 py-9 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-50 text-teal-700 ring-1 ring-teal-100">
              <FileSpreadsheet className="h-5 w-5" />
            </span>
            <p className="mt-3 text-sm font-semibold text-slate-800">
              No Vault spreadsheets found yet
            </p>
            <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500">
              Click <strong>Create Google Sheet</strong> above to set up your private JobVault spreadsheet in seconds.
            </p>
          </div>
        ) : (
          <ul className="mt-4 space-y-2.5">
            {spreadsheets.map((sheet) => (
              <li
                key={sheet.id}
                className="group flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200/80 bg-slate-50/40 px-4 py-3.5 transition-all hover:border-teal-300 hover:bg-white hover:shadow-md"
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700 ring-1 ring-teal-200/70 transition-colors group-hover:bg-teal-600 group-hover:text-white">
                    <FileSpreadsheet className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-slate-900 group-hover:text-teal-800">
                      {sheet.name}
                    </p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-slate-500 font-tabular">
                      <span className="truncate max-w-[220px] sm:max-w-xs">{sheet.id}</span>
                      {sheet.modifiedTime && (
                        <span className="inline-flex items-center gap-1 font-sans text-slate-500">
                          · <Clock className="h-3 w-3" /> Updated{' '}
                          {new Date(sheet.modifiedTime).toLocaleDateString()}
                        </span>
                      )}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSelectExisting(sheet.id)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  Open vault
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
