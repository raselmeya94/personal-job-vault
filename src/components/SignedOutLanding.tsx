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
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="w-full border-b border-slate-200/90 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-5 sm:px-8">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-teal-700 to-teal-600 text-white shadow-xs">
              <FileSpreadsheet className="h-4 w-4" />
            </span>
            <span className="font-display text-lg font-bold tracking-tight text-slate-900">
              JobVault
            </span>
          </div>
          <span className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
            Google Sheets backed
          </span>
        </div>
      </header>

      <main className="flex flex-1 items-center">
        <div className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-8 sm:py-10">
          <div className="grid grid-cols-1 items-stretch overflow-hidden rounded-xl border border-slate-200 bg-white md:grid-cols-12">
            {/* Left: Welcoming Sign-In Area */}
            <div className="flex flex-col justify-center p-7 sm:p-10 md:col-span-6 lg:p-12">
              <p className="text-xs font-medium text-teal-800">
                Welcome to JobVault
              </p>
              <h1
                className="mt-2.5 text-3xl font-bold tracking-tight text-slate-900 sm:text-[34px] sm:leading-[1.15]"
                style={{ textWrap: 'balance' }}
              >
                Your personal job tracker, synced to Google Sheets.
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

              <div className="mt-6 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
                <span>PDF extractor</span>
                <span aria-hidden="true">·</span>
                <span>Portal autofill</span>
                <span aria-hidden="true">·</span>
                <span>72h payment alerts</span>
                <span aria-hidden="true">·</span>
                <span>Admit-card keys</span>
              </div>
            </div>

            {/* Right: Side-by-side Editorial Photo (stays right from md: 768px+ instead of dropping below) */}
            <div className="relative order-first min-h-[220px] bg-slate-200 md:order-last md:col-span-6 md:min-h-[420px]">
              <img
                src={heroDeskImg}
                alt="Printed application forms neatly organized beside a matte teal document folder"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            </div>
          </div>
        </div>
      </main>

      <AppFooter />
    </div>
  );
}
