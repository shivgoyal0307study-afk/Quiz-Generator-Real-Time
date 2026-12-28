import type { User } from 'firebase/auth';
import { LogOut } from 'lucide-react';
import type { AppView } from '@/src/types';

interface HeaderProps {
  user: User | null;
  view: AppView;
  authLoading: boolean;
  onNavigate: (view: AppView) => void;
  onSignIn: () => void;
  onSignOut: () => void;
}

export function Header({
  user,
  view,
  authLoading,
  onNavigate,
  onSignIn,
  onSignOut,
}: HeaderProps) {
  const shortName = user?.displayName?.split(' ')[0] || user?.email?.split('@')[0] || 'Account';

  return (
    <header className="sticky top-0 z-40 h-16 border-b border-[#E2E8F0] bg-white/95 backdrop-blur-sm">
      <div className="max-w-7xl mx-auto h-full px-5 sm:px-8 flex items-center justify-between gap-6">
        <button
          type="button"
          onClick={() => onNavigate({ name: 'landing' })}
          className="font-display text-lg font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5] rounded"
        >
          Quizzer
        </button>

        <nav aria-label="Primary" className="flex items-center gap-6 text-sm font-medium text-[#475569]">
          <button
            type="button"
            onClick={() => onNavigate({ name: 'landing' })}
            className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5] rounded px-1 py-0.5 ${
              view.name === 'landing' || view.name === 'player-room' ? 'text-[#0F172A] font-semibold' : ''
            }`}
          >
            Join
          </button>
          <button
            type="button"
            onClick={() => {
              if (user) {
                onNavigate({ name: 'host-dashboard' });
              } else {
                onSignIn();
              }
            }}
            className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5] rounded px-1 py-0.5 ${
              view.name === 'host-dashboard' || view.name === 'host-room' ? 'text-[#0F172A] font-semibold' : ''
            }`}
          >
            Host
          </button>
        </nav>

        <div className="flex items-center shrink-0">
          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              aria-label={`Sign out (${shortName})`}
              title={`Sign out (${shortName})`}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-[#F1F5F9] text-xs font-medium text-[#0F172A] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5]"
            >
              <span className="max-w-[100px] truncate">{shortName}</span>
              <LogOut className="w-3.5 h-3.5 text-[#475569]" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              disabled={authLoading}
              className="px-4 py-2 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-90 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5] focus-visible:ring-offset-2"
            >
              Sign in
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
