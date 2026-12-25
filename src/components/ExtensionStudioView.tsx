import { useState } from 'react';
import {
  Download,
  Check,
  Copy,
  FileSearch,
  Sparkles,
  KeyRound,
  Bell,
  ExternalLink,
  LogOut,
  Upload,
  Link2,
  ShieldCheck,
  Clock,
  FileSpreadsheet,
} from 'lucide-react';
import type { AutofillProfile, SheetMetadata } from '../types';
import { downloadChromeExtensionZip } from '../lib/extensionBuilder';
import { notify, notifyError } from '../lib/notify';

interface ExtensionStudioViewProps {
  sheetMeta: SheetMetadata;
  profile: AutofillProfile;
}

type PreviewTab = 'login' | 'scan' | 'fill' | 'keys';

export function ExtensionStudioView({
  sheetMeta,
  profile,
}: ExtensionStudioViewProps) {
  const [downloading, setDownloading] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewTab, setPreviewTab] = useState<PreviewTab>('login');
  const [lockToMySheet, setLockToMySheet] = useState(false);
  const [chromeExtClientId, setChromeExtClientId] = useState('');
  const [copiedId, setCopiedId] = useState(false);

  const apiBaseUrl =
    typeof window !== 'undefined' ? window.location.origin : '';

  const handleDownload = async () => {
    setDownloading(true);
    setError(null);
    setDownloaded(false);
    try {
      await downloadChromeExtensionZip({
        apiBaseUrl,
        sheetMeta,
        profile,
        lockToMySheet,
        chromeExtensionClientId: chromeExtClientId.trim() || undefined,
      });
      setDownloaded(true);
      notify('success', 'Extension downloaded', 'Unzip it, then load the folder in chrome://extensions (Developer mode > Load unpacked).');
    } catch (err: any) {
      setError(err?.message || 'Could not build the Chrome extension package.');
      notifyError(err, 'Could not build the extension', 'Could not build the Chrome extension package.');
    } finally {
      setDownloading(false);
    }
  };

  const handleCopySheetId = async () => {
    try {
      await navigator.clipboard.writeText(sheetMeta.spreadsheetId);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1500);
    } catch {
      notify('warning', 'Could not copy', 'Your browser blocked clipboard access. Select the Sheet ID and copy it manually.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-600 to-indigo-500 text-white shadow-lg shadow-teal-600/30">
          <Download className="h-5 w-5" />
        </span>
        <div>
          <h2 className="text-xl font-bold tracking-tight text-slate-900">
            Download Chrome extension (v1.9.0)
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            A Manifest V3 mini-app with Google Sign-In, auto Sheet creation,
            background PDF extraction, quick Applicant Copy / Admit Card Google
            Drive upload, and repeating 72-hour unpaid payment alerts.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Config & Install steps */}
        <div className="space-y-6 lg:col-span-7">
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-lg shadow-slate-900/5 transition-shadow hover:shadow-xl hover:shadow-slate-900/10">
            <h3 className="text-base font-semibold text-slate-900">
              Extension packaging mode
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              Choose whether anyone installing the extension automatically gets
              their own personal Google Sheet, or pre-link it to your current
              sheet.
            </p>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setLockToMySheet(false)}
                className={`rounded-xl border-2 p-4 text-left transition-all hover:-translate-y-0.5 ${
                  !lockToMySheet
                    ? 'border-teal-600 bg-gradient-to-br from-teal-50 to-indigo-50/60 shadow-lg shadow-teal-600/10'
                    : 'border-slate-200 bg-white hover:border-teal-300 hover:shadow-md'
                }`}
              >
                <p className="text-sm font-semibold text-slate-900">
                  Universal (recommended)
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Anyone who installs and signs in with Google automatically gets
                  a fresh Personal Job Vault sheet in their own Google Drive.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setLockToMySheet(true)}
                className={`rounded-xl border-2 p-4 text-left transition-all hover:-translate-y-0.5 ${
                  lockToMySheet
                    ? 'border-teal-600 bg-gradient-to-br from-teal-50 to-indigo-50/60 shadow-lg shadow-teal-600/10'
                    : 'border-slate-200 bg-white hover:border-teal-300 hover:shadow-md'
                }`}
              >
                <p className="text-sm font-semibold text-slate-900">
                  Pre-linked to my sheet
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Personal build pre-filled with your current Sheet ID and
                  autofill profile for instant single-account use.
                </p>
              </button>
            </div>

            <dl className="mt-5 divide-y divide-slate-200 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <dt className="text-slate-500">Extraction server URL</dt>
                <dd className="font-mono text-slate-900 break-all">{apiBaseUrl}</dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <dt className="text-slate-500">Background payment alerts</dt>
                <dd className="font-mono text-slate-900">
                  Every 30m (72h unpaid + closing date)
                </dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <dt className="text-slate-500">Sign-in mode</dt>
                <dd className="font-mono text-slate-900">
                  {chromeExtClientId.trim()
                    ? 'Native Chrome Extension OAuth'
                    : 'Web App Connect (no Cloud Console setup)'}
                </dd>
              </div>
              {lockToMySheet && (
                <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <dt className="text-slate-500">Pre-linked Sheet ID</dt>
                  <dd className="flex items-center gap-1.5 font-mono text-slate-900">
                    <span className="truncate max-w-[260px]">
                      {sheetMeta.spreadsheetId}
                    </span>
                    <button
                      type="button"
                      onClick={handleCopySheetId}
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-800"
                      title="Copy Sheet ID"
                    >
                      {copiedId ? (
                        <Check className="h-3.5 w-3.5 text-green-700" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </dd>
                </div>
              )}
            </dl>

            <label className="mt-4 block border-t border-slate-200 pt-4">
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Optional: Dedicated Chrome Extension OAuth Client ID
              </span>
              <input
                type="text"
                value={chromeExtClientId}
                onChange={(e) => setChromeExtClientId(e.target.value)}
                placeholder="Leave blank to use one-click Web App Connect (recommended)"
                className="w-full rounded-xl border-2 border-slate-200 hover:border-teal-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </label>

            {error && (
              <p role="alert" className="mt-3 text-xs font-medium text-red-700">
                {error}
              </p>
            )}

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={downloading}
                onClick={handleDownload}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-teal-500 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-teal-600/30 transition-all hover:-translate-y-0.5 hover:shadow-xl hover:shadow-teal-600/40 disabled:opacity-60 whitespace-nowrap"
              >
                <Download className="h-4 w-4" />
                {downloading
                  ? 'Building zip package...'
                  : 'Download Extension (.zip)'}
              </button>
              {downloaded && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-green-700">
                  <Check className="h-3.5 w-3.5" />
                  Downloaded jobvault-chrome-extension.zip
                </span>
              )}
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-lg shadow-slate-900/5 transition-shadow hover:shadow-xl hover:shadow-slate-900/10">
            <h3 className="text-base font-semibold text-slate-900">
              How repeating 72-hour alerts work
            </h3>
            <div className="mt-3 divide-y divide-slate-200 text-xs text-slate-700">
              <div className="flex items-center justify-between gap-4 py-2">
                <span>Applied &amp; unpaid (24h–72h remaining)</span>
                <span className="font-mono text-slate-900 whitespace-nowrap">
                  Repeats every 4 hours
                </span>
              </div>
              <div className="flex items-center justify-between gap-4 py-2">
                <span>Applied &amp; unpaid (12h–24h remaining)</span>
                <span className="font-mono text-amber-800 whitespace-nowrap">
                  Repeats every 1 hour
                </span>
              </div>
              <div className="flex items-center justify-between gap-4 py-2">
                <span>Applied &amp; unpaid (under 12h or overdue)</span>
                <span className="font-mono font-semibold text-red-700 whitespace-nowrap">
                  Repeats every 30 min
                </span>
              </div>
              <div className="flex items-center justify-between gap-4 py-2">
                <span>Not applied &amp; closing within 3 days</span>
                <span className="font-mono text-slate-900 whitespace-nowrap">
                  Every 6h (2h on last day)
                </span>
              </div>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-slate-500">
              Click <strong>Test Notification</strong> inside the extension
              Settings tab after installing to verify Chrome notifications work
              on your device.
            </p>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-lg shadow-slate-900/5 transition-shadow hover:shadow-xl hover:shadow-slate-900/10">
            <h3 className="text-base font-semibold text-slate-900">
              How to install in Chrome
            </h3>
            <ol className="mt-4 space-y-3 text-sm text-slate-700">
              <li className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-teal-600 to-indigo-500 font-mono text-[10px] font-bold text-white shadow-md shadow-teal-600/25">01</span>
                <span>Unzip <span className="font-mono text-xs text-slate-900">jobvault-chrome-extension.zip</span> into a permanent folder.</span>
              </li>
              <li className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-teal-600 to-indigo-500 font-mono text-[10px] font-bold text-white shadow-md shadow-teal-600/25">02</span>
                <span>Open Chrome and visit <span className="font-mono text-xs text-slate-900">chrome://extensions</span>.</span>
              </li>
              <li className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-teal-600 to-indigo-500 font-mono text-[10px] font-bold text-white shadow-md shadow-teal-600/25">03</span>
                <span>Toggle on <strong className="font-semibold text-slate-900">Developer mode</strong> and click <strong className="font-semibold text-slate-900">Load unpacked</strong>.</span>
              </li>
              <li className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-teal-600 to-indigo-500 font-mono text-[10px] font-bold text-white shadow-md shadow-teal-600/25">04</span>
                <span>Open the pinned JobVault icon and click <strong>Sign in with Google</strong> — it opens this app, where you click <strong>Connect Extension</strong> once to finish!</span>
              </li>
            </ol>
          </section>
        </div>

        {/* Right: Interactive Popup Preview (matches v1.4) */}
        <div className="lg:col-span-5">
          <div className="rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-100 via-teal-50/60 to-indigo-50/70 p-5 shadow-lg shadow-slate-900/5">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-xs font-medium text-slate-600">
                Extension mini-app preview (v1.9.0)
              </p>
              <span className="font-mono text-[11px] text-slate-500">400 px</span>
            </div>

            <div className="mx-auto w-full max-w-[388px] overflow-hidden rounded-2xl border border-slate-200 bg-slate-50 shadow-2xl shadow-slate-900/15 ring-4 ring-white/70">
              {/* Sticky Brand Header */}
              <div className="flex items-center justify-between border-b border-slate-200 bg-white px-3.5 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-teal-600 to-indigo-500 text-white shadow-md shadow-teal-600/30">
                    <FileSpreadsheet className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="font-display text-[13px] font-bold leading-tight text-slate-900">
                      JobVault
                    </p>
                    <p className="truncate text-[10.5px] text-slate-500">
                      {previewTab === 'login'
                        ? 'Personal job ledger'
                        : 'Connected · Personal Job Vault'}
                    </p>
                  </div>
                </div>

                {previewTab !== 'login' ? (
                  <div className="flex items-center gap-1 shrink-0">
                    <span
                      title="Check Alerts"
                      className="relative flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600"
                    >
                      <Bell className="h-3.5 w-3.5" />
                      <span className="absolute -right-1 -top-1 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-red-600 px-0.5 text-[9px] font-bold text-white font-tabular">
                        1
                      </span>
                    </span>
                    <span
                      title="Open Sheet"
                      className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </span>
                    <span
                      title="Sign out"
                      className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                    </span>
                  </div>
                ) : (
                  <span className="text-[10.5px] font-medium text-slate-400">
                    Sign in required
                  </span>
                )}
              </div>

              {/* Compact 3-stat strip when signed in */}
              {previewTab !== 'login' && (
                <div className="grid grid-cols-3 divide-x divide-slate-200 border-b border-slate-200 bg-white">
                  <div className="px-2 py-2 text-center">
                    <p className="font-tabular text-xs font-bold text-slate-900">12</p>
                    <p className="text-[10px] text-slate-500">Saved</p>
                  </div>
                  <div className="px-2 py-2 text-center">
                    <p className="font-tabular text-xs font-bold text-amber-700">1</p>
                    <p className="text-[10px] text-slate-500">Unpaid 72h</p>
                  </div>
                  <div className="px-2 py-2 text-center">
                    <p className="font-tabular text-xs font-bold text-teal-800">8</p>
                    <p className="text-[10px] text-slate-500">Keys stored</p>
                  </div>
                </div>
              )}

              {/* Segmented Pill Tabs with Icons */}
              <div className="border-b border-slate-200 bg-white px-2.5 py-2">
                <div className="grid grid-cols-4 gap-1 rounded-lg bg-slate-100 p-1 text-[11px]">
                  {(
                    [
                      ['login', 'Sign-In', ShieldCheck],
                      ['scan', 'Scan', FileSearch],
                      ['fill', 'Autofill', Sparkles],
                      ['keys', 'Keys', KeyRound],
                    ] as const
                  ).map(([tab, label, Icon]) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setPreviewTab(tab)}
                      className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1.5 font-medium transition-all whitespace-nowrap ${
                        previewTab === tab
                          ? 'bg-gradient-to-r from-teal-600 to-teal-500 text-white shadow-md shadow-teal-600/25'
                          : 'text-slate-500 hover:bg-white hover:text-slate-800'
                      }`}
                    >
                      <Icon className="h-3 w-3 shrink-0" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="min-h-[268px] p-3.5 text-xs text-slate-700">
                {previewTab === 'login' && (
                  <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        Sign in to start your Job Vault
                      </p>
                      <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600">
                        Your vault auto-creates a private spreadsheet in your
                        own Google Drive and tracks 72-hour unpaid payment
                        deadlines.
                      </p>
                    </div>
                    <div className="space-y-2 border-t border-slate-100 pt-2.5 text-[11px] text-slate-600">
                      <div className="flex items-center gap-2">
                        <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-teal-700" />
                        <span>Auto-creates Personal Job Vault sheet</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Clock className="h-3.5 w-3.5 shrink-0 text-teal-700" />
                        <span>Repeating 72h unpaid payment alerts</span>
                      </div>
                    </div>
                    <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium text-slate-800 shadow-xs">
                      <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-teal-700 text-[9px] font-bold text-white">
                        G
                      </span>
                      <span>Sign in with Google</span>
                    </div>
                  </div>
                )}

                {previewTab === 'scan' && (
                  <div className="space-y-3">
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                        Circular PDF link
                      </label>
                      <div className="flex gap-1.5">
                        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px] text-slate-500">
                          <Link2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <span className="truncate font-mono">
                            https://acc.teletalk.com.bd/...pdf
                          </span>
                        </div>
                        <span className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px] font-semibold text-teal-800 whitespace-nowrap">
                          Use Tab
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-3.5 text-center">
                      <div className="flex h-7 w-7 items-center justify-center rounded-full bg-teal-50 text-teal-700">
                        <Upload className="h-3.5 w-3.5" />
                      </div>
                      <p className="text-[11px] font-semibold text-slate-800">
                        Drop or choose PDF / image
                      </p>
                      <p className="text-[10px] text-slate-500">
                        Replaces default browser file picker
                      </p>
                    </div>

                    <div className="rounded-lg bg-gradient-to-r from-teal-600 to-teal-500 px-3 py-2.5 text-center text-[12px] font-semibold text-white shadow-xs">
                      Extract Circular Details
                    </div>

                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[10.5px] leading-relaxed text-amber-900">
                      On private preview URLs, the popup shows a one-click button
                      to finish extracting inside the web app instead of throwing
                      a JSON error.
                    </p>
                  </div>
                )}

                {previewTab === 'fill' && (
                  <div className="space-y-2.5 rounded-lg border border-slate-200 bg-white p-3.5">
                    <p className="font-semibold text-slate-900">
                      One-click portal autofill
                    </p>
                    <p className="text-[11.5px] leading-relaxed text-slate-600">
                      Reads your personal AutofillProfile tab and fills Name,
                      Father/Mother, DOB, NID, Email, Phone, Addresses, SSC,
                      HSC, Graduation, Masters, Quota, and Skills on any open
                      application form.
                    </p>
                    <div className="rounded-lg bg-gradient-to-r from-teal-600 to-teal-500 px-3 py-2 text-center font-semibold text-white">
                      Autofill Active Portal Form
                    </div>
                  </div>
                )}

                {previewTab === 'keys' && (
                  <div className="space-y-2.5">
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">
                      1 urgent reminder: 18h 20m left to pay (72h rule)
                    </div>
                    <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3.5">
                      <p className="font-semibold text-slate-900">
                        Post-payment admit-card keys
                      </p>
                      <p className="text-[11.5px] leading-relaxed text-slate-600">
                        Select an applied job, mark Payment as Paid, and save
                        User ID + Password so repeating alerts stop and your
                        keys stay archived in Google Sheets.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
