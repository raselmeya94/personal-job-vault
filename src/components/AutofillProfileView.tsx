import { useEffect, useState } from 'react';
import { Check, GraduationCap, RotateCcw, Save, Sparkles, UserRound } from 'lucide-react';
import type { AutofillProfile } from '../types';

interface AutofillProfileViewProps {
  profile: AutofillProfile;
  saving: boolean;
  onRequestSave: (updated: AutofillProfile) => void;
}

const SECTIONS: Array<{
  title: string;
  subtitle: string;
  icon: typeof UserRound;
  chip: string;
  fields: Array<{ key: keyof AutofillProfile; label: string; placeholder?: string; span?: 2; type?: string }>;
}> = [
  {
    title: 'Identity & Contact',
    subtitle: 'Matched against applicant name, parent, NID, email, phone, and address inputs on job portals.',
    icon: UserRound,
    chip: 'from-teal-600 to-emerald-500',
    fields: [
      { key: 'fullName', label: 'Full Name (Applicant)', placeholder: 'As printed on NID / certificates' },
      { key: 'dateOfBirth', label: 'Date of Birth', placeholder: 'YYYY-MM-DD' },
      { key: 'fatherName', label: "Father's Name" },
      { key: 'motherName', label: "Mother's Name" },
      { key: 'gender', label: 'Gender', placeholder: 'Male / Female / Other' },
      { key: 'nationality', label: 'Nationality', placeholder: 'e.g., Bangladeshi' },
      { key: 'nidNumber', label: 'National ID (NID) Number' },
      { key: 'quota', label: 'Quota (if applicable)', placeholder: 'e.g., Non-Quota' },
      { key: 'email', label: 'Email Address', type: 'email', placeholder: 'you@example.com' },
      { key: 'phone', label: 'Mobile / Phone Number', type: 'tel', placeholder: '01XXXXXXXXX' },
      { key: 'presentAddress', label: 'Present / Mailing Address', span: 2, placeholder: 'Village/Road, Post Office, Upazila, District' },
      { key: 'permanentAddress', label: 'Permanent Address', span: 2, placeholder: 'Village/Road, Post Office, Upazila, District' },
    ],
  },
  {
    title: 'Academic Background',
    subtitle: 'Used when filling SSC, HSC, Bachelor/Honours, and Masters sections.',
    icon: GraduationCap,
    chip: 'from-indigo-600 to-sky-500',
    fields: [
      { key: 'sscBoard', label: 'SSC Board', placeholder: 'e.g., Dhaka' },
      { key: 'sscYear', label: 'SSC Passing Year', placeholder: 'YYYY' },
      { key: 'sscGpa', label: 'SSC GPA / Result', placeholder: 'e.g., 5.00' },
      { key: 'hscBoard', label: 'HSC Board', placeholder: 'e.g., Dhaka' },
      { key: 'hscYear', label: 'HSC Passing Year', placeholder: 'YYYY' },
      { key: 'hscGpa', label: 'HSC GPA / Result', placeholder: 'e.g., 5.00' },
      { key: 'graduationDegree', label: 'Graduation Degree', placeholder: 'e.g., B.Sc. in CSE' },
      { key: 'graduationUniversity', label: 'University / Institution' },
      { key: 'graduationYear', label: 'Graduation Year', placeholder: 'YYYY' },
      { key: 'graduationCgpa', label: 'Graduation CGPA', placeholder: 'e.g., 3.75' },
      { key: 'mastersDegree', label: 'Masters Degree (optional)' },
      { key: 'mastersUniversity', label: 'Masters University' },
      { key: 'mastersYear', label: 'Masters Year', placeholder: 'YYYY' },
      { key: 'mastersCgpa', label: 'Masters CGPA' },
      { key: 'skills', label: 'Key Skills / Languages', span: 2, placeholder: 'e.g., Bangla & English typing, MS Office, Programming' },
    ],
  },
];

export function AutofillProfileView({
  profile,
  saving,
  onRequestSave,
}: AutofillProfileViewProps) {
  const [draft, setDraft] = useState<AutofillProfile>(profile);

  useEffect(() => {
    setDraft(profile);
  }, [profile]);

  const keys = Object.keys(draft) as Array<keyof AutofillProfile>;
  const filledCount = keys.filter((k) => draft[k].trim().length > 0).length;
  const totalCount = keys.length;
  const pct = totalCount ? Math.round((filledCount / totalCount) * 100) : 0;
  const isDirty = keys.some((k) => draft[k] !== profile[k]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onRequestSave(draft);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Hero / Readiness Banner */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-6 sm:p-7">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-teal-500 via-emerald-400 to-indigo-500" />
        <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-gradient-to-br from-teal-400/15 to-indigo-400/15 blur-2xl" />

        <div className="relative flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="flex items-start gap-4 max-w-2xl">
            <span className="hidden sm:flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-600 to-indigo-500 text-white shadow-lg shadow-teal-500/30">
              <UserRound className="h-6 w-6" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-2xl font-extrabold tracking-tight text-slate-900">
                  Autofill profile
                </h2>
                <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2.5 py-0.5 text-[11px] font-semibold text-teal-800 ring-1 ring-teal-200">
                  <Sparkles className="h-3 w-3" />
                  1-click portal fill
                </span>
                {isDirty && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200">
                    Unsaved edits
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                Stored in the{' '}
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-medium text-slate-800">
                  AutofillProfile
                </span>{' '}
                tab of your Google Sheet. Your Chrome extension reads these values to fill Teletalk, bank, and private forms automatically.
              </p>
            </div>
          </div>

          {/* Readiness meter + quick actions */}
          <div className="flex flex-col gap-3 sm:min-w-[260px] rounded-xl border border-slate-200/80 bg-slate-50/70 p-4">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-xs font-semibold text-slate-700">Profile readiness</span>
              <span className="font-mono text-sm font-bold text-teal-800 font-tabular">
                {filledCount}/{totalCount} · {pct}%
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200/80 shadow-inner">
              <div
                className="h-full rounded-full bg-gradient-to-r from-teal-500 via-emerald-500 to-indigo-500 transition-all duration-500"
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-0.5">
              {isDirty && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setDraft(profile)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-60"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset
                </button>
              )}
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-60 whitespace-nowrap"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? 'Saving...' : 'Save profile'}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Field Sections */}
      {SECTIONS.map((section) => {
        const Icon = section.icon;
        const secFilled = section.fields.filter((f) => draft[f.key].trim().length > 0).length;
        const secTotal = section.fields.length;
        return (
          <section
            key={section.title}
            className="rounded-2xl border border-slate-200/80 bg-white p-6 sm:p-7"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 pb-4">
              <div className="flex items-center gap-3">
                <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${section.chip} text-white shadow-md`}>
                  <Icon className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {section.title}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">{section.subtitle}</p>
                </div>
              </div>
              <span
                className={`rounded-full px-3 py-1 font-mono text-xs font-semibold ring-1 font-tabular ${
                  secFilled === secTotal
                    ? 'bg-emerald-50 text-emerald-800 ring-emerald-200'
                    : 'bg-slate-50 text-slate-600 ring-slate-200'
                }`}
              >
                {secFilled}/{secTotal} filled
              </span>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
              {section.fields.map((field) => {
                const hasVal = draft[field.key].trim().length > 0;
                return (
                  <label
                    key={field.key}
                    className={`group block ${field.span === 2 ? 'sm:col-span-2' : ''}`}
                  >
                    <span className="mb-1.5 flex items-center justify-between gap-2 text-xs font-semibold text-slate-700">
                      <span>{field.label}</span>
                      {hasVal && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-emerald-700">
                          <Check className="h-3 w-3" />
                          Ready
                        </span>
                      )}
                    </span>
                    <input
                      type={field.type || 'text'}
                      value={draft[field.key]}
                      onChange={(e) =>
                        setDraft({ ...draft, [field.key]: e.target.value })
                      }
                      placeholder={field.placeholder || ''}
                      className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:outline-none focus:ring-4 focus:ring-teal-600/10 ${
                        hasVal
                          ? 'border-slate-200 bg-emerald-50/20'
                          : 'border-slate-200 bg-slate-50/50'
                      }`}
                    />
                  </label>
                );
              })}
            </div>
          </section>
        );
      })}

      {/* Bottom Save Action Bar */}
      <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white/90 px-5 py-3.5 shadow-lg backdrop-blur-md">
        <p className="text-xs text-slate-600">
          {isDirty ? (
            <span className="font-semibold text-amber-800">
              You have unsaved profile changes — save to sync with your Chrome extension.
            </span>
          ) : (
            <span>
              <strong className="font-semibold text-slate-800">{filledCount}</strong> of{' '}
              <strong className="font-semibold text-slate-800">{totalCount}</strong> fields synced with Google Sheets.
            </span>
          )}
        </p>
        <div className="flex items-center gap-2.5 ml-auto">
          {isDirty && (
            <button
              type="button"
              disabled={saving}
              onClick={() => setDraft(profile)}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              Discard changes
            </button>
          )}
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60 whitespace-nowrap"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Saving to Sheet...' : 'Save profile to Google Sheet'}
          </button>
        </div>
      </div>
    </form>
  );
}
