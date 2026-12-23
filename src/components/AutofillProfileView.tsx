import { useEffect, useState } from 'react';
import type { AutofillProfile } from '../types';

interface AutofillProfileViewProps {
  profile: AutofillProfile;
  saving: boolean;
  onRequestSave: (updated: AutofillProfile) => void;
}

const SECTIONS: Array<{
  title: string;
  subtitle: string;
  fields: Array<{ key: keyof AutofillProfile; label: string; placeholder?: string; span?: 2; type?: string }>;
}> = [
  {
    title: 'Identity & Contact',
    subtitle: 'Matched against applicant name, parent, NID, email, phone, and address inputs on job portals.',
    fields: [
      { key: 'fullName', label: 'Full Name (Applicant)' },
      { key: 'dateOfBirth', label: 'Date of Birth', placeholder: 'YYYY-MM-DD' },
      { key: 'fatherName', label: "Father's Name" },
      { key: 'motherName', label: "Mother's Name" },
      { key: 'gender', label: 'Gender', placeholder: 'Male / Female / Other' },
      { key: 'nationality', label: 'Nationality', placeholder: 'e.g., Bangladeshi' },
      { key: 'nidNumber', label: 'National ID (NID) Number' },
      { key: 'quota', label: 'Quota (if applicable)', placeholder: 'e.g., Non-Quota' },
      { key: 'email', label: 'Email Address', type: 'email' },
      { key: 'phone', label: 'Mobile / Phone Number', type: 'tel' },
      { key: 'presentAddress', label: 'Present / Mailing Address', span: 2 },
      { key: 'permanentAddress', label: 'Permanent Address', span: 2 },
    ],
  },
  {
    title: 'Academic Background',
    subtitle: 'Used when filling SSC, HSC, Bachelor/Honours, and Masters sections.',
    fields: [
      { key: 'sscBoard', label: 'SSC Board' },
      { key: 'sscYear', label: 'SSC Passing Year', placeholder: 'YYYY' },
      { key: 'sscGpa', label: 'SSC GPA / Result' },
      { key: 'hscBoard', label: 'HSC Board' },
      { key: 'hscYear', label: 'HSC Passing Year', placeholder: 'YYYY' },
      { key: 'hscGpa', label: 'HSC GPA / Result' },
      { key: 'graduationDegree', label: 'Graduation Degree', placeholder: 'e.g., B.Sc. in CSE' },
      { key: 'graduationUniversity', label: 'University / Institution' },
      { key: 'graduationYear', label: 'Graduation Year', placeholder: 'YYYY' },
      { key: 'graduationCgpa', label: 'Graduation CGPA' },
      { key: 'mastersDegree', label: 'Masters Degree (optional)' },
      { key: 'mastersUniversity', label: 'Masters University' },
      { key: 'mastersYear', label: 'Masters Year', placeholder: 'YYYY' },
      { key: 'mastersCgpa', label: 'Masters CGPA' },
      { key: 'skills', label: 'Key Skills / Languages', span: 2 },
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

  const filledCount = Object.values(draft).filter((v) => v.trim().length > 0).length;
  const totalCount = Object.keys(draft).length;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onRequestSave(draft);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-slate-900">
            Autofill profile
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Stored in the <span className="font-mono text-xs text-slate-800">AutofillProfile</span> tab of your Google Sheet. Your Chrome extension reads this profile to fill government and private application forms in one click.
          </p>
        </div>
        <span className="font-mono text-xs text-slate-500 font-tabular whitespace-nowrap shrink-0">
          {filledCount} / {totalCount} fields saved
        </span>
      </div>

      {SECTIONS.map((section) => (
        <section
          key={section.title}
          className="rounded-lg border border-slate-200 bg-white p-6"
        >
          <div className="border-b border-slate-200 pb-3">
            <h3 className="text-base font-semibold text-slate-900">
              {section.title}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">{section.subtitle}</p>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {section.fields.map((field) => (
              <label
                key={field.key}
                className={`block ${field.span === 2 ? 'sm:col-span-2' : ''}`}
              >
                <span className="mb-1 block text-xs font-medium text-slate-700">
                  {field.label}
                </span>
                <input
                  type={field.type || 'text'}
                  value={draft[field.key]}
                  onChange={(e) =>
                    setDraft({ ...draft, [field.key]: e.target.value })
                  }
                  placeholder={field.placeholder || ''}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
                />
              </label>
            ))}
          </div>
        </section>
      ))}

      <div className="flex items-center justify-end gap-3">
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-teal-700 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
        >
          {saving ? 'Saving to Sheet...' : 'Save profile to Google Sheet'}
        </button>
      </div>
    </form>
  );
}
