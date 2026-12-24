import { ArrowUpRight } from 'lucide-react';

export const CREATOR_NAME = 'Md. Rasel Meya';
// Set your portfolio URL here or via VITE_PORTFOLIO_URL in your hosting environment
export const CREATOR_PORTFOLIO_URL = (
  import.meta.env.VITE_PORTFOLIO_URL || ''
).trim();

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function AppFooter() {
  const year = new Date().getFullYear();
  const safePortfolioUrl = isSafeHttpUrl(CREATOR_PORTFOLIO_URL)
    ? CREATOR_PORTFOLIO_URL
    : '';

  return (
    <footer className="mt-auto border-t border-white/60 bg-white/60 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-2 px-6 py-4 text-xs text-slate-500 sm:flex-row">
        <p>
          © {year}{' '}
          <span className="bg-gradient-to-r from-teal-700 to-indigo-600 bg-clip-text font-bold text-transparent">JobVault</span>
          <span className="mx-2 text-slate-300" aria-hidden="true">
            ·
          </span>
          Built by{' '}
          <span className="font-medium text-slate-800">{CREATOR_NAME}</span>
        </p>

        {safePortfolioUrl ? (
          <a
            href={safePortfolioUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-teal-800 transition-colors hover:text-teal-950 hover:underline"
          >
            Portfolio
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        ) : (
          <span className="text-slate-400">Personal Job Circular Vault</span>
        )}
      </div>
    </footer>
  );
}
