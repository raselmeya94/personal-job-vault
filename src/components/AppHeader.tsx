import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ChevronDown,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileUp,
  Home,
  ListChecks,
  LogOut,
  RefreshCw,
  Repeat2,
  UserRound,
} from 'lucide-react';
import type { SheetMetadata } from '../types';

export type WorkspaceTab = 'home' | 'ledger' | 'extract' | 'profile' | 'extension';

interface AppHeaderProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  user: User | null;
  sheetMeta: SheetMetadata | null;
  urgentCount: number;
  syncing: boolean;
  onSyncSheet: () => void;
  onSwitchSheet: () => void;
  onSignOut: () => void;
}

const NAV_ITEMS: ReadonlyArray<{
  key: WorkspaceTab;
  label: string;
  icon: typeof Home;
}> = [
  { key: 'home', label: 'Home', icon: Home },
  { key: 'ledger', label: 'Ledger', icon: ListChecks },
  { key: 'extract', label: 'Extract PDF', icon: FileUp },
  { key: 'profile', label: 'Autofill', icon: UserRound },
  { key: 'extension', label: 'Extension', icon: Download },
];

function getInitials(user: User | null): string {
  const source = user?.displayName?.trim() || user?.email?.trim() || 'U';
  const parts = source.split(/[\s.@_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function getShortName(user: User | null): string {
  const display = user?.displayName?.trim();
  if (display) return display.split(/\s+/)[0];
  const email = user?.email?.trim();
  if (email) return email.split('@')[0];
  return 'Account';
}

export function AppHeader({
  activeTab,
  onSelectTab,
  user,
  sheetMeta,
  urgentCount,
  syncing,
  onSyncSheet,
  onSwitchSheet,
  onSignOut,
}: AppHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [menuOpen]);

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/90 bg-white/95 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
        {/* Left: Brand mark + sheet context */}
        <button
          type="button"
          onClick={() => onSelectTab('home')}
          className="group flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40 rounded-lg pr-1"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-teal-700 to-teal-600 text-white shadow-xs transition-transform duration-150 group-hover:scale-[1.03]">
            <FileSpreadsheet className="h-[18px] w-[18px]" />
          </span>
          <span className="flex flex-col leading-tight">
            <span className="font-display text-[17px] font-bold tracking-tight text-slate-900">
              JobVault
            </span>
            {sheetMeta ? (
              <span className="max-w-[140px] truncate text-[11px] font-medium text-slate-500 sm:max-w-[190px]">
                {sheetMeta.title}
              </span>
            ) : (
              <span className="text-[11px] text-slate-500">
                Google Sheets vault
              </span>
            )}
          </span>
        </button>

        {/* Center: Interactive segmented navigation (desktop/tablet) */}
        {sheetMeta && (
          <nav
            aria-label="Primary"
            className="hidden md:flex items-center gap-1 rounded-lg bg-slate-100/90 p-1"
          >
            {NAV_ITEMS.map(({ key, label, icon: Icon }) => {
              const isActive = activeTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onSelectTab(key)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition-all duration-150 whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'bg-white text-teal-800 shadow-xs'
                      : 'text-slate-600 hover:bg-white/60 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{label}</span>
                  {key === 'ledger' && urgentCount > 0 && (
                    <span
                      title={`${urgentCount} urgent reminder${urgentCount === 1 ? '' : 's'}`}
                      className="ml-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red-600 px-1 font-mono text-[10px] font-semibold text-white font-tabular"
                    >
                      {urgentCount > 9 ? '9+' : urgentCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        )}

        {/* Right: Sync shortcut + interactive account dropdown */}
        <div className="flex items-center gap-2 shrink-0">
          {sheetMeta && (
            <button
              type="button"
              onClick={onSyncSheet}
              disabled={syncing}
              title="Sync live rows from Google Sheets"
              aria-label="Sync Google Sheet"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-teal-800 disabled:opacity-60"
            >
              <RefreshCw
                className={`h-4 w-4 ${syncing ? 'animate-spin text-teal-700' : ''}`}
              />
            </button>
          )}

          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white pl-1.5 pr-2.5 text-xs font-medium text-slate-800 transition-colors hover:border-slate-300 hover:bg-slate-50"
            >
              {user?.photoURL ? (
                <img
                  src={user.photoURL}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-6 w-6 rounded-md object-cover"
                />
              ) : (
                <span className="flex h-6 w-6 items-center justify-center rounded-md bg-teal-50 text-[10px] font-bold text-teal-800">
                  {getInitials(user)}
                </span>
              )}
              <span className="hidden sm:inline max-w-[110px] truncate">
                {getShortName(user)}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-slate-400 transition-transform duration-150 ${
                  menuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {menuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-2 w-64 origin-top-right overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg"
              >
                <div className="border-b border-slate-100 bg-slate-50/70 px-4 py-3">
                  <p className="truncate text-xs font-semibold text-slate-900">
                    {user?.displayName || 'Connected account'}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-slate-500">
                    {user?.email || 'Signed in with Google'}
                  </p>
                  {sheetMeta && (
                    <p className="mt-2 truncate font-mono text-[10.5px] text-teal-800">
                      {sheetMeta.title} · {sheetMeta.applicationsTabName}
                    </p>
                  )}
                </div>

                {sheetMeta && (
                  <div className="py-1.5">
                    <a
                      href={sheetMeta.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex w-full items-center gap-2.5 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-teal-800"
                    >
                      <ExternalLink className="h-3.5 w-3.5 text-slate-400" />
                      Open in Google Sheets
                    </a>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onSyncSheet();
                      }}
                      className="flex w-full items-center gap-2.5 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-teal-800"
                    >
                      <RefreshCw className="h-3.5 w-3.5 text-slate-400" />
                      Sync sheet now
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onSwitchSheet();
                      }}
                      className="flex w-full items-center gap-2.5 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-teal-800"
                    >
                      <Repeat2 className="h-3.5 w-3.5 text-slate-400" />
                      Switch spreadsheet
                    </button>
                  </div>
                )}

                <div className="border-t border-slate-100 py-1.5">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onSignOut();
                    }}
                    className="flex w-full items-center gap-2.5 px-4 py-2 text-xs font-medium text-red-700 transition-colors hover:bg-red-50"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Sign out
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Compact mobile navigation row */}
      {sheetMeta && (
        <nav
          aria-label="Mobile primary"
          className="flex md:hidden items-center gap-1 overflow-x-auto border-t border-slate-100 bg-slate-50/70 px-3 py-1.5"
        >
          {NAV_ITEMS.map(({ key, label, icon: Icon }) => {
            const isActive = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onSelectTab(key)}
                aria-current={isActive ? 'page' : undefined}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-white text-teal-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{label}</span>
                {key === 'ledger' && urgentCount > 0 && (
                  <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 font-mono text-[9px] font-bold text-white font-tabular">
                    {urgentCount > 9 ? '9+' : urgentCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      )}
    </header>
  );
}
