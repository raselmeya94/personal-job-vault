import { useEffect, useState } from 'react';
import {
  AlertOctagon,
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type { JobRecord } from '../types';
import type { StageRollbackImpact } from '../lib/deadlines';

interface RollbackGuardModalProps {
  open: boolean;
  job: JobRecord | null;
  impact: StageRollbackImpact | null;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

const CONFIRM_WORD = 'ROLLBACK';

export function RollbackGuardModal({
  open,
  job,
  impact,
  busy = false,
  onConfirm,
  onCancel,
}: RollbackGuardModalProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [ackDrive, setAckDrive] = useState(false);
  const [ackFields, setAckFields] = useState(false);
  const [ackAlerts, setAckAlerts] = useState(false);
  const [ackIntent, setAckIntent] = useState(false);
  const [typedConfirm, setTypedConfirm] = useState('');
  const [cooldown, setCooldown] = useState(3);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setAckDrive(false);
    setAckFields(false);
    setAckAlerts(false);
    setAckIntent(false);
    setTypedConfirm('');
    setCooldown(3);
  }, [open, job?.id, impact?.toStatus]);

  useEffect(() => {
    if (!open || step !== 3) return;
    setCooldown(3);
    const id = window.setInterval(() => {
      setCooldown((c) => {
        if (c <= 1) {
          window.clearInterval(id);
          return 0;
        }
        return c - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [open, step]);

  if (!open || !job || !impact) return null;

  const clearedFieldLabels: string[] = [];
  if (impact.clearsUserId) clearedFieldLabels.push(`User ID (${job.userId.trim()})`);
  if (impact.clearsPaymentRef) clearedFieldLabels.push(`Payment Ref (${job.paymentRef.trim()})`);
  if (impact.clearsPassword) clearedFieldLabels.push('Password / Key');
  if (impact.clearsAppliedAt) clearedFieldLabels.push('Applied Timestamp (72h history)');

  const needsDriveAck = impact.docsToTrash.length > 0;
  const needsFieldsAck = clearedFieldLabels.length > 0;
  const needsAlertsAck = impact.stopsPaymentAlerts;

  const step2Ready =
    (!needsDriveAck || ackDrive) &&
    (!needsFieldsAck || ackFields) &&
    (!needsAlertsAck || ackAlerts) &&
    ackIntent;

  const step3Ready =
    !busy && cooldown === 0 && typedConfirm.trim().toUpperCase() === CONFIRM_WORD;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rollback-guard-title"
    >
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-xl border-2 border-red-300 bg-white shadow-2xl">
        {/* Header */}
        <div className="border-b border-red-200 bg-red-50 px-6 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-red-700 text-white shadow-xs">
                <ShieldAlert className="h-5 w-5" />
              </span>
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-red-800">
                  Super-Admin Safeguard · Step {step} of 3
                </p>
                <h3
                  id="rollback-guard-title"
                  className="mt-0.5 text-base font-bold text-red-950"
                >
                  Confirm Backward Stage Rollback
                </h3>
              </div>
            </div>
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="rounded p-1 text-red-400 hover:bg-red-100 hover:text-red-800"
              aria-label="Cancel rollback"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs">
            <span className="max-w-[180px] truncate font-semibold text-slate-900">
              {job.postName}
            </span>
            <span className="ml-auto inline-flex items-center gap-1.5 font-medium">
              <span className="rounded border border-slate-200 bg-slate-100 px-2 py-0.5 text-slate-700">
                {impact.fromStatus}
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-red-700" />
              <span className="rounded bg-red-700 px-2 py-0.5 text-white">
                {impact.toStatus}
              </span>
            </span>
          </div>
        </div>

        {/* Body */}
        <div className="px-6 py-5 text-sm text-slate-700">
          {step === 1 && (
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50/70 px-3.5 py-3 text-xs leading-relaxed text-red-950">
                <AlertOctagon className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                <p>
                  This application is already confirmed at <strong>{impact.fromStatus}</strong>.
                  Moving it back to <strong>{impact.toStatus}</strong> is a destructive action
                  and will remove related files and saved records listed below.
                </p>
              </div>

              {impact.docsToTrash.length > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs">
                  <p className="flex items-center gap-1.5 font-semibold text-amber-950">
                    <Trash2 className="h-3.5 w-3.5 text-amber-800" />
                    Google Drive PDFs that will be moved to Trash ({impact.docsToTrash.length}):
                  </p>
                  <ul className="mt-2 space-y-1.5">
                    {impact.docsToTrash.map((doc) => (
                      <li
                        key={doc.url}
                        className="flex items-center justify-between gap-2 rounded border border-amber-200 bg-white px-2.5 py-1.5"
                      >
                        <span className="font-medium text-slate-900">{doc.label}</span>
                        <a
                          href={doc.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-teal-800 hover:underline"
                        >
                          Open / Backup
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Exact impact on this application
                </p>
                <ul className="mt-2 list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-slate-800">
                  {impact.consequences.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                  <li>
                    An audit note (<span className="font-mono">Rollback: {impact.fromStatus} → {impact.toStatus}</span>) will be added to the Ledger row.
                  </li>
                </ul>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              <p className="text-xs leading-relaxed text-slate-600">
                Check every statement below to confirm you understand the consequences of rolling back{' '}
                <strong className="text-slate-900">{job.postName}</strong>:
              </p>

              {needsDriveAck && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-red-200 bg-red-50/50 p-3 text-xs leading-relaxed text-red-950 hover:bg-red-50">
                  <input
                    type="checkbox"
                    checked={ackDrive}
                    onChange={(e) => setAckDrive(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-red-300 text-red-700 focus:ring-red-600"
                  />
                  <span>
                    I understand <strong>{impact.docsToTrash.length} PDF file(s)</strong> (
                    {impact.docsToTrash.map((d) => d.label).join(', ')}) will be moved to{' '}
                    <strong>Google Drive Trash</strong> and unlinked from this row.
                  </span>
                </label>
              )}

              {needsFieldsAck && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-red-200 bg-red-50/50 p-3 text-xs leading-relaxed text-red-950 hover:bg-red-50">
                  <input
                    type="checkbox"
                    checked={ackFields}
                    onChange={(e) => setAckFields(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-red-300 text-red-700 focus:ring-red-600"
                  />
                  <span>
                    I understand the saved <strong>{clearedFieldLabels.join(', ')}</strong> will be
                    cleared from Google Sheets.
                  </span>
                </label>
              )}

              {needsAlertsAck && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs leading-relaxed text-amber-950 hover:bg-amber-50">
                  <input
                    type="checkbox"
                    checked={ackAlerts}
                    onChange={(e) => setAckAlerts(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-amber-300 text-amber-700 focus:ring-amber-600"
                  />
                  <span>
                    I understand the <strong>72-hour unpaid payment alert timer</strong> will stop
                    for this job.
                  </span>
                </label>
              )}

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-300 bg-slate-50 p-3 text-xs leading-relaxed text-slate-900 hover:bg-slate-100">
                <input
                  type="checkbox"
                  checked={ackIntent}
                  onChange={(e) => setAckIntent(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-400 text-red-700 focus:ring-red-600"
                />
                <span>
                  This is <strong>NOT</strong> a mistake — I intentionally want to roll back this
                  application from <strong>{impact.fromStatus}</strong> to{' '}
                  <strong>{impact.toStatus}</strong>.
                </span>
              </label>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <div className="rounded-lg border border-red-300 bg-red-50 px-3.5 py-3 text-xs leading-relaxed text-red-950">
                <p className="font-bold">Final Confirmation Required</p>
                <p className="mt-1">
                  To proceed with moving{' '}
                  <strong>
                    {impact.docsToTrash.length > 0
                      ? `${impact.docsToTrash.length} Drive PDF(s) to Trash`
                      : 'this application backward'}
                  </strong>{' '}
                  and reverting status to <strong>{impact.toStatus}</strong>, type{' '}
                  <code className="rounded bg-white px-1.5 py-0.5 font-mono font-bold text-red-800 border border-red-200">
                    {CONFIRM_WORD}
                  </code>{' '}
                  below.
                </p>
              </div>

              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                  Type {CONFIRM_WORD} to unlock
                </span>
                <input
                  type="text"
                  autoFocus
                  value={typedConfirm}
                  onChange={(e) => setTypedConfirm(e.target.value)}
                  placeholder={`Type ${CONFIRM_WORD}`}
                  className="w-full rounded-md border border-red-300 px-3 py-2.5 font-mono text-sm uppercase tracking-wider text-slate-900 focus:border-red-700 focus:outline-none focus:ring-2 focus:ring-red-700/20"
                />
              </label>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-4">
          <div className="flex items-center gap-2">
            {step > 1 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-60"
            >
              Keep &ldquo;{impact.fromStatus}&rdquo;
            </button>
          </div>

          {step === 1 && (
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex items-center gap-1.5 rounded-md bg-red-700 px-4 py-2 text-xs font-semibold text-white hover:bg-red-800"
            >
              I reviewed the impact — Continue
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}

          {step === 2 && (
            <button
              type="button"
              disabled={!step2Ready}
              onClick={() => setStep(3)}
              className="inline-flex items-center gap-1.5 rounded-md bg-red-700 px-4 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-45"
            >
              Continue to final check
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}

          {step === 3 && (
            <button
              type="button"
              disabled={!step3Ready}
              onClick={onConfirm}
              className="inline-flex items-center gap-1.5 rounded-md bg-red-700 px-4 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-45"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {busy
                ? 'Rolling back...'
                : cooldown > 0
                  ? `Wait ${cooldown}s...`
                  : impact.docsToTrash.length > 0
                    ? 'Trash PDFs & Roll Back'
                    : 'Confirm Rollback'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
