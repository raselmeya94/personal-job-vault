import { useState } from 'react';
import { FileSpreadsheet, FolderOpen, Link2, Plus, RefreshCw } from 'lucide-react';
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
    <div className="mx-auto max-w-4xl px-6 py-12">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Connect your Job Vault spreadsheet
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
          Every extracted job circular, payment reference, User ID, password, and
          autofill profile is stored directly inside your own Google Sheet.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-6 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <div className="flex items-center gap-2.5 text-slate-900">
            <FileSpreadsheet className="h-5 w-5 text-teal-700" />
            <h2 className="text-base font-semibold">Create a new Vault Sheet</h2>
          </div>
          <p className="mt-2 text-sm text-slate-600">
            Creates a formatted spreadsheet with two tabs: <span className="font-mono text-xs text-slate-800">Applications</span> and <span className="font-mono text-xs text-slate-800">AutofillProfile</span>.
          </p>
          <div className="mt-5 space-y-3">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-slate-700">
                Spreadsheet title
              </span>
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Personal Job Vault"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>
            <button
              type="button"
              disabled={busy || !newTitle.trim()}
              onClick={() => onCreateNew(newTitle.trim())}
              className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-teal-700 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
            >
              <Plus className="h-4 w-4" />
              {busy ? 'Creating sheet...' : 'Create Google Sheet'}
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <div className="flex items-center gap-2.5 text-slate-900">
            <Link2 className="h-5 w-5 text-teal-700" />
            <h2 className="text-base font-semibold">Connect by link or ID</h2>
          </div>
          <p className="mt-2 text-sm text-slate-600">
            Already have a Google Sheet you want to use? Paste its URL or ID below.
          </p>
          <form onSubmit={handleConnectUrl} className="mt-5 space-y-3">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-slate-700">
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
                className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>
            {inputError && (
              <p className="text-xs font-medium text-red-700">{inputError}</p>
            )}
            <button
              type="submit"
              disabled={busy || !sheetUrlOrId.trim()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-60"
            >
              Connect existing sheet
            </button>
          </form>
        </div>
      </div>

      <div className="mt-8 border-t border-slate-200 pt-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <FolderOpen className="h-4 w-4 text-slate-500" />
            <span>Vault spreadsheets created with JobVault</span>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading || busy}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {loading ? (
          <div className="mt-4 space-y-2">
            {[0, 1].map((i) => (
              <div
                key={i}
                className="h-12 animate-pulse rounded-md border border-slate-200 bg-slate-100"
              />
            ))}
          </div>
        ) : spreadsheets.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">
            No spreadsheets created by this app were found yet. Create a new
            Vault Sheet above to get started.
          </p>
        ) : (
          <div className="mt-4 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
            {spreadsheets.map((sheet) => (
              <div
                key={sheet.id}
                className="flex flex-wrap items-center justify-between gap-4 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-900">
                    {sheet.name}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-slate-500 font-tabular">
                    {sheet.id}
                    {sheet.modifiedTime
                      ? ` · Updated ${new Date(sheet.modifiedTime).toLocaleDateString()}`
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSelectExisting(sheet.id)}
                  className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:border-teal-700 hover:text-teal-800 whitespace-nowrap shrink-0"
                >
                  Open sheet
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
