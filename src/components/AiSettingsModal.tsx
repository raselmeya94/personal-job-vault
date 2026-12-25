import { useState } from 'react';
import { AlertTriangle, Bot, CheckCircle2, ExternalLink, Eye, EyeOff, Pencil, Save, Trash2, X } from 'lucide-react';
import { AI_PROVIDERS, aiSettings, type AiProvider, type AiSettings } from '../lib/aiSettings';
import { notify } from '../lib/notify';

export function AiSettingsModal({ required = false, onClose }: { required?: boolean; onClose: () => void }) {
  const [saved, setSaved] = useState<AiSettings>(() => aiSettings());
  const [ai, setAi] = useState<AiSettings>(saved);
  const [editing, setEditing] = useState<boolean>(() => !saved[saved.provider].apiKey);
  const [showKey, setShowKey] = useState(false);

  const hasSavedBefore = Boolean(
    saved.gemini.apiKey || saved.groq.apiKey || saved.gemini.model || saved.groq.model
  );
  const info = AI_PROVIDERS[ai.provider];
  const current = ai[ai.provider];

  const maskKey = (key: string) =>
    !key ? 'Not set' : key.length <= 10 ? '••••••••' : `${key.slice(0, 6)}••••••••••••${key.slice(-4)}`;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-settings-title"
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 to-fuchsia-500 text-white shadow-md">
              <Bot className="h-5 w-5" />
            </span>
            <div>
              <h3 id="ai-settings-title" className="text-base font-bold text-slate-900">
                AI settings
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Which AI reads circular PDFs and Applicant Copies.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {required && (
          <p className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-relaxed text-amber-900">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
            PDF and job extraction need your own AI key. Choose Gemini or Groq, add the API key, save, then try again.
          </p>
        )}

        {!editing ? (
          <>
            <div className="mt-5 space-y-3">
              {(Object.keys(AI_PROVIDERS) as AiProvider[]).map((p) => {
                const pInfo = AI_PROVIDERS[p];
                const pCfg = saved[p];
                const isActive = saved.provider === p;
                return (
                  <div
                    key={p}
                    className={`rounded-xl border p-4 transition-all ${
                      isActive
                        ? 'border-violet-600 bg-violet-50/50 ring-2 ring-violet-600/10'
                        : 'border-slate-200 bg-slate-50/50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900">{pInfo.label}</span>
                        {isActive ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                            <CheckCircle2 className="h-3 w-3" /> Active
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              if (!pCfg.apiKey) {
                                setAi({ ...saved, provider: p });
                                setEditing(true);
                                return;
                              }
                              const next = aiSettings({ ...saved, provider: p });
                              setSaved(next);
                              setAi(next);
                              notify('success', 'Active AI switched', `Now using ${pInfo.label}.`);
                            }}
                            className="rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 hover:border-violet-500 hover:text-violet-700"
                          >
                            Use this
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setAi({ ...saved, provider: p });
                            setShowKey(false);
                            setEditing(true);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-violet-700 hover:bg-violet-50"
                        >
                          <Pencil className="h-3 w-3" /> Edit
                        </button>
                        {(pCfg.apiKey || pCfg.model) && (
                          <button
                            type="button"
                            onClick={() => {
                              const next = aiSettings({ ...saved, [p]: { model: '', apiKey: '' } });
                              setSaved(next);
                              setAi(next);
                              notify('info', `${pInfo.label} cleared`, 'Removed saved model & API key from browser.');
                            }}
                            title="Clear saved model & key"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    <dl className="mt-3 grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
                      <div>
                        <dt className="text-slate-500">Model</dt>
                        <dd className="font-mono font-semibold text-slate-800">
                          {pCfg.model || `${pInfo.models[0]} (default)`}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">API key</dt>
                        <dd className="font-mono font-semibold text-slate-800">{maskKey(pCfg.apiKey)}</dd>
                      </div>
                    </dl>
                  </div>
                );
              })}
            </div>

            <p className="mt-4 border-t border-slate-200/80 pt-3.5 text-[11px] leading-relaxed text-slate-500">
              Saved only in this browser and sent to your JobVault server with each extraction.
            </p>

            <div className="mt-4 flex items-center justify-between gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setAi(saved);
                  setShowKey(false);
                  setEditing(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-violet-200 bg-violet-50 px-3.5 py-2 text-sm font-semibold text-violet-800 hover:bg-violet-100"
              >
                <Pencil className="h-3.5 w-3.5" />
                Edit settings
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
              >
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="mt-5 space-y-4">
              <div>
                <span className="mb-1.5 block text-xs font-semibold text-slate-700">Provider</span>
                <div className="grid grid-cols-2 gap-2">
                  {(Object.keys(AI_PROVIDERS) as AiProvider[]).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setAi({ ...ai, provider: p })}
                      className={`rounded-xl border px-3.5 py-2.5 text-sm font-semibold ${
                        ai.provider === p
                          ? 'border-violet-600 bg-violet-50 text-violet-900 ring-4 ring-violet-600/10'
                          : 'border-slate-200 bg-slate-50/50 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {AI_PROVIDERS[p].label}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-500">{info.note}</p>
              </div>

              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-700">Model</span>
                <div className="flex gap-2">
                  <select
                    value={info.models.includes(current.model) ? current.model : '__custom__'}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAi({ ...ai, [ai.provider]: { ...current, model: v === '__custom__' ? '' : v } });
                    }}
                    className="rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 text-xs font-semibold text-slate-800 focus:border-violet-600 focus:bg-white focus:outline-none focus:ring-4 focus:ring-violet-600/10"
                  >
                    {info.models.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                    <option value="__custom__">Custom ID...</option>
                  </select>
                  <input
                    value={current.model}
                    onChange={(e) => setAi({ ...ai, [ai.provider]: { ...current, model: e.target.value.trim() } })}
                    placeholder={`Default: ${info.models[0]}`}
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-violet-600 focus:bg-white focus:outline-none focus:ring-4 focus:ring-violet-600/10"
                  />
                </div>
                <span className="mt-1 block text-[11px] text-slate-500">
                  Select from dropdown or type any custom model ID.
                </span>
              </label>

              <label className="block">
                <span className="mb-1.5 flex items-center justify-between gap-2 text-xs font-semibold text-slate-700">
                  <span>{info.label} API key</span>
                  <a
                    href={info.keyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 text-[11px] font-medium text-violet-700 hover:underline"
                  >
                    Get a key <ExternalLink className="h-3 w-3" />
                  </a>
                </span>
                <div className="relative">
                  <input
                    type={showKey ? 'text' : 'password'}
                    autoComplete="off"
                    value={current.apiKey}
                    onChange={(e) => setAi({ ...ai, [ai.provider]: { ...current, apiKey: e.target.value.trim() } })}
                    placeholder={info.keyPrefix}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/50 py-2.5 pl-3.5 pr-10 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-violet-600 focus:bg-white focus:outline-none focus:ring-4 focus:ring-violet-600/10"
                  />
                  <button
                    type="button"
                    aria-label={showKey ? 'Hide key' : 'Show key'}
                    onClick={() => setShowKey(!showKey)}
                    className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-slate-400 hover:text-slate-700"
                  >
                    {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <span className={`mt-1 block text-[11px] ${current.apiKey ? 'text-slate-500' : 'font-semibold text-amber-700'}`}>
                  Required. Extraction runs only with your own key.
                </span>
              </label>
            </div>

            <p className="mt-5 border-t border-slate-200/80 pt-4 text-[11px] leading-relaxed text-slate-500">
              Saved only in this browser and sent only to your JobVault server with each extraction.
            </p>

            <div className="mt-4 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  if (hasSavedBefore) {
                    setAi(saved);
                    setEditing(false);
                  } else {
                    onClose();
                  }
                }}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = aiSettings(ai);
                  setSaved(next);
                  setEditing(false);
                  setShowKey(false);
                  notify(
                    'success',
                    hasSavedBefore ? 'AI settings updated' : 'AI settings saved',
                    `Active: ${info.label} · ${current.model || info.models[0]}.`
                  );
                }}
                disabled={!current.apiKey}
                className="inline-flex items-center gap-2 rounded-xl bg-violet-700 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Save className="h-4 w-4" />
                {hasSavedBefore ? 'Update' : 'Save'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
