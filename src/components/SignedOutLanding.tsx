import { FileSpreadsheet } from 'lucide-react';
import heroDeskImg from '../assets/images/jobvault_hero_desk_1797999360464.jpg';
import { AppFooter } from './AppFooter';

interface SignedOutLandingProps {
  onSignIn: () => void;
  isSigningIn: boolean;
  notice: string | null;
}

export function SignedOutLanding({
  onSignIn,
  isSigningIn,
  notice,
}: SignedOutLandingProps) {
  return (
    <div className="min-h-screen text-slate-900 flex flex-col">
      <header className="w-full border-b border-white/60 bg-white/70 backdrop-blur-xl">
        <div className="h-0.5 w-full bg-gradient-to-r from-teal-500 via-emerald-400 to-indigo-500" />
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-5 sm:px-8">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-teal-600 via-teal-500 to-indigo-500 text-white shadow-[0_8px_20px_-8px_rgba(13,148,136,0.8)]">
              <FileSpreadsheet className="h-5 w-5" />
            </span>
            <span className="font-display text-lg font-extrabold tracking-tight">
              <span className="bg-gradient-to-r from-teal-700 to-indigo-600 bg-clip-text text-transparent">Job</span>Vault
            </span>
          </div>
          <span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800 ring-1 ring-teal-200 whitespace-nowrap shrink-0">
            Google Sheets backed
          </span>
        </div>
      </header>

      <main className="flex flex-1 items-center">
        <div className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-8 sm:py-12">
          <div className="jv-screen grid grid-cols-1 items-stretch overflow-hidden rounded-3xl border border-white/70 bg-white/90 shadow-[0_40px_100px_-40px_rgba(15,23,42,0.45)] backdrop-blur md:grid-cols-12">
            {/* Left: Welcoming Sign-In Area */}
            <div className="flex flex-col justify-center p-7 sm:p-10 md:col-span-6 lg:p-12">
              <p className="inline-flex w-fit items-center gap-1.5 rounded-full bg-gradient-to-r from-teal-50 to-indigo-50 px-3 py-1 text-xs font-semibold text-teal-800 ring-1 ring-teal-200">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                Welcome to JobVault
              </p>
              <h1
                className="mt-4 text-3xl font-extrabold tracking-tight text-slate-900 sm:text-[40px] sm:leading-[1.1]"
                style={{ textWrap: 'balance' }}
              >
                Your personal job tracker,{' '}
                <span className="bg-gradient-to-r from-teal-600 via-emerald-500 to-indigo-600 bg-clip-text text-transparent">
                  synced to Google Sheets.
                </span>
              </h1>
              <p className="mt-3.5 text-sm leading-relaxed text-slate-600">
                Save circular details from PDFs, autofill job portals with your
                Chrome extension, get 72-hour unpaid payment reminders, and keep
                admit-card User IDs and passwords organized inside your own
                spreadsheet.
              </p>

              <div className="mt-6 border-t border-slate-200 pt-5">
                <button
                  type="button"
                  onClick={onSignIn}
                  disabled={isSigningIn}
                  className="gsi-material-button w-full sm:w-auto"
                >
                  <span className="gsi-material-button-icon" aria-hidden="true">
                    <svg
                      version="1.1"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 48 48"
                      className="block h-5 w-5"
                    >
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                    </svg>
                  </span>
                  <span>
                    {isSigningIn ? 'Signing in...' : 'Sign in with Google'}
                  </span>
                </button>

                <p className="mt-3 text-xs leading-relaxed text-slate-500">
                  With your permission, JobVault creates or opens a private
                  Personal Job Vault sheet in your Google Drive.
                </p>

                {notice && (
                  <p
                    role="alert"
                    className="mt-2.5 text-xs font-medium text-red-700"
                  >
                    {notice}
                  </p>
                )}
              </div>

              <div className="mt-6 flex flex-wrap items-center gap-2 text-xs">
                {['PDF extractor', 'Portal autofill', '72h payment alerts', 'Admit-card keys'].map((f) => (
                  <span
                    key={f}
                    className="rounded-full border border-slate-200 bg-white px-3 py-1 font-medium text-slate-600 shadow-sm"
                  >
                    {f}
                  </span>
                ))}
              </div>
            </div>

            {/* Right: Side-by-side Editorial Photo (stays right from md: 768px+ instead of dropping below) */}
            <div className="relative order-first min-h-[220px] overflow-hidden bg-slate-200 md:order-last md:col-span-6 md:min-h-[460px]">
              <img
                src={heroDeskImg}
                alt="Printed application forms neatly organized beside a matte teal document folder"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover transition-transform duration-[2000ms] hover:scale-105"
              />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-teal-900/40 via-transparent to-indigo-500/20" />
            </div>
          </div>
        </div>
      </main>

      <AppFooter />
    </div>
  );
}
