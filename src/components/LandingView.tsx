import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { ArrowRight, ShieldAlert } from 'lucide-react';
import { formatUserError } from '@/src/lib/firebase';
import { LIMITS, normalizeRoomCode, ROOM_CODE_REGEX } from '@/src/lib/quizUtils';

interface LandingViewProps {
  user: User | null;
  authLoading?: boolean;
  authError: string | null;
  onSignIn: () => void;
  onJoinRoom: (roomCode: string, displayName: string) => Promise<void>;
  onOpenHostDashboard: () => void;
}

export function LandingView({
  user,
  authLoading = false,
  authError,
  onSignIn,
  onJoinRoom,
  onOpenHostDashboard,
}: LandingViewProps) {
  const [roomCode, setRoomCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  useEffect(() => {
    if (user && !displayName) {
      const initial = (user.displayName || user.email?.split('@')[0] || '').slice(
        0,
        LIMITS.PLAYER_NAME_MAX,
      );
      setDisplayName(initial);
    }
  }, [user?.uid]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoinError(null);
    const cleanCode = normalizeRoomCode(roomCode);
    if (!ROOM_CODE_REGEX.test(cleanCode)) {
      setJoinError('Enter a 6-character room code.');
      return;
    }
    const cleanName = displayName.trim();
    if (!cleanName) {
      setJoinError('Enter your name.');
      return;
    }

    setJoining(true);
    try {
      await onJoinRoom(cleanCode, cleanName);
    } catch (err) {
      setJoinError(formatUserError(err, 'Unable to join room.'));
    } finally {
      setJoining(false);
    }
  };

  return (
    <main className="min-h-[calc(100vh-4rem)] flex items-center justify-center px-5 sm:px-8 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-1">
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-[#0F172A] text-balance">
            Ready To Become Quizzer ?!
          </h1>
        </div>

        {user ? (
          <form
            onSubmit={handleSubmit}
            className="border border-[#E2E8F0] bg-white rounded-2xl p-6 shadow-sm space-y-4"
          >
            <div>
              <label
                htmlFor="join-code"
                className="block text-xs font-medium text-[#475569] mb-1.5"
              >
                Room Code
              </label>
              <input
                id="join-code"
                type="text"
                inputMode="text"
                autoComplete="off"
                placeholder="A7K9M2"
                value={roomCode}
                onChange={(e) => setRoomCode(normalizeRoomCode(e.target.value))}
                maxLength={6}
                className="w-full h-11 px-3.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F172A] placeholder-[#64748B] font-mono uppercase tracking-[0.22em] text-sm focus:outline-none focus:border-[#4F46E5] focus:ring-2 focus:ring-[#4F46E5]/15 focus:bg-white"
              />
            </div>

            <div>
              <label
                htmlFor="join-name"
                className="block text-xs font-medium text-[#475569] mb-1.5"
              >
                Name
              </label>
              <input
                id="join-name"
                type="text"
                autoComplete="name"
                placeholder="Alex"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={LIMITS.PLAYER_NAME_MAX}
                className="w-full h-11 px-3.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F172A] placeholder-[#64748B] text-sm focus:outline-none focus:border-[#4F46E5] focus:ring-2 focus:ring-[#4F46E5]/15 focus:bg-white"
              />
            </div>

            {joinError && (
              <p role="alert" className="text-xs text-red-700 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                {joinError}
              </p>
            )}

            <div className="flex flex-col sm:flex-row gap-3 pt-1">
              <button
                type="submit"
                disabled={joining}
                className="flex-1 inline-flex items-center justify-center gap-2 h-11 px-5 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-60 text-sm font-semibold text-white transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5] focus-visible:ring-offset-2"
              >
                {joining ? 'Joining...' : 'Join Room'}
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onOpenHostDashboard}
                className="inline-flex items-center justify-center h-11 px-5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-sm font-medium text-[#0F172A] transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5] focus-visible:ring-offset-2"
              >
                Host Quiz
              </button>
            </div>
          </form>
        ) : (
          <div className="border border-[#E2E8F0] bg-white rounded-2xl p-6 shadow-sm text-center space-y-4">
            {authError && (
              <p role="alert" className="text-xs text-red-700 flex items-center justify-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                {authError}
              </p>
            )}
            <button
              type="button"
              onClick={onSignIn}
              disabled={authLoading}
              className="w-full inline-flex items-center justify-center gap-2.5 h-11 px-6 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-90 text-sm font-semibold text-white transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5] focus-visible:ring-offset-2"
            >
              Sign in with Google
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
