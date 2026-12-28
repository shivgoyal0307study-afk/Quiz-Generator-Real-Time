import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Copy,
  FileUp,
  Monitor,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  FIRESTORE_QUOTA_URL,
  formatUserError,
  isQuotaExceededError,
} from '@/src/lib/firebase';
import {
  createRoom,
  deleteRoom,
  duplicateRoom,
  fetchHostRooms,
  readCachedHostRooms,
  saveQuestionsBatch,
  writeCachedHostRooms,
} from '@/src/lib/quizService';
import { LIMITS } from '@/src/lib/quizUtils';
import type { QuestionDraft, Room, RoomDisplayMode } from '@/src/types';
import { PdfQuizGeneratorModal } from '@/src/components/PdfQuizGeneratorModal';

interface HostDashboardProps {
  user: User;
  onOpenRoom: (roomCode: string) => void;
}

export function HostDashboard({ user, onOpenRoom }: HostDashboardProps) {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [quotaReached, setQuotaReached] = useState(false);

  const [title, setTitle] = useState('');
  const [defaultTimerSec, setDefaultTimerSec] = useState<number>(LIMITS.TIMER_DEFAULT);
  const [displayMode, setDisplayMode] = useState<RoomDisplayMode>('both');
  const [creating, setCreating] = useState(false);
  const [confirmDeleteCode, setConfirmDeleteCode] = useState<string | null>(null);
  const [duplicatingCode, setDuplicatingCode] = useState<string | null>(null);
  const [pdfModalOpen, setPdfModalOpen] = useState(false);

  const hostName = (user.displayName || user.email?.split('@')[0] || 'Host').slice(
    0,
    LIMITS.HOST_NAME_MAX,
  );

  const loadRooms = async () => {
    setLoading(true);
    setError(null);
    setQuotaReached(false);
    try {
      const list = await fetchHostRooms(user.uid);
      setRooms(list);
      writeCachedHostRooms(user.uid, list);
    } catch (err) {
      if (isQuotaExceededError(err)) {
        const cached = readCachedHostRooms(user.uid);
        setRooms(cached);
        setQuotaReached(true);
        setError(null);
      } else {
        setError(formatUserError(err, 'Unable to load your quiz rooms.'));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRooms();
  }, [user.uid]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError('Enter a quiz title.');
      return;
    }
    setCreating(true);
    try {
      const room = await createRoom({
        hostId: user.uid,
        hostName,
        title,
        defaultTimerSec,
        displayMode,
      });
      const updated = [room, ...rooms];
      setRooms(updated);
      writeCachedHostRooms(user.uid, updated);
      setTitle('');
      onOpenRoom(room.code);
    } catch (err) {
      if (isQuotaExceededError(err)) setQuotaReached(true);
      setError(formatUserError(err, 'Could not create quiz room.'));
    } finally {
      setCreating(false);
    }
  };

  const handleDuplicate = async (room: Room) => {
    setDuplicatingCode(room.code);
    setError(null);
    try {
      const cloned = await duplicateRoom(room, user.uid, hostName);
      setRooms((prev) => {
        const next = [cloned, ...prev];
        writeCachedHostRooms(user.uid, next);
        return next;
      });
    } catch (err) {
      if (isQuotaExceededError(err)) setQuotaReached(true);
      setError(formatUserError(err, 'Could not duplicate quiz deck.'));
    } finally {
      setDuplicatingCode(null);
    }
  };

  const handleDelete = async (code: string) => {
    setError(null);
    try {
      await deleteRoom(code);
      setRooms((prev) => {
        const next = prev.filter((r) => r.code !== code);
        writeCachedHostRooms(user.uid, next);
        return next;
      });
      setConfirmDeleteCode(null);
    } catch (err) {
      if (isQuotaExceededError(err)) setQuotaReached(true);
      setError(formatUserError(err, 'Could not delete quiz room.'));
    }
  };

  const statusLabel = (status: Room['status']) => {
    switch (status) {
      case 'lobby':
        return { text: 'Lobby', color: 'text-[#475569]', icon: Clock };
      case 'question_active':
        return { text: 'Live', color: 'text-amber-700', icon: Play };
      case 'question_reveal':
        return { text: 'Revealing', color: 'text-[#4F46E5]', icon: Play };
      case 'finished':
        return { text: 'Finished', color: 'text-emerald-700', icon: CheckCircle2 };
    }
  };

  return (
    <main className="max-w-7xl mx-auto px-5 sm:px-8 py-10 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E2E8F0] pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Quiz Rooms</h1>
        <p className="text-sm text-[#64748B] font-mono tabular-nums">
          {rooms.length} {rooms.length === 1 ? 'room' : 'rooms'}
          {quotaReached && rooms.length > 0 ? ' (cached)' : ''}
        </p>
      </div>

      {quotaReached && (
        <div
          role="status"
          className="border border-amber-200 bg-amber-50 rounded-xl px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-amber-900">
                Daily database limit reached
              </p>
              <p className="text-xs text-amber-800 leading-relaxed">
                Your saved rooms are safe. Free-tier quotas reset daily at midnight Pacific Time.
                {rooms.length > 0
                  ? ' Showing your last saved rooms below.'
                  : ' Try again after the reset or review your database plan.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => void loadRooms()}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-amber-300 bg-white hover:bg-amber-100/60 text-xs font-medium text-amber-900 transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Retry
            </button>
            <a
              href={FIRESTORE_QUOTA_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center h-9 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-xs font-semibold text-white transition-colors whitespace-nowrap"
            >
              View Usage
            </a>
          </div>
        </div>
      )}

      {/* Create Room Form */}
      <form
        onSubmit={handleCreate}
        className="border border-[#E2E8F0] bg-white rounded-xl p-6 space-y-4 shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-[#0F172A]">New Room</h2>
          <button
            type="button"
            onClick={() => setPdfModalOpen(true)}
            className="inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#0F172A] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <FileUp className="w-3.5 h-3.5 text-[#4F46E5]" />
            Import with Gemini
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          <div className="md:col-span-5">
            <label htmlFor="room-title" className="block text-xs font-medium text-[#475569] mb-1.5">
              Quiz Title
            </label>
            <input
              id="room-title"
              type="text"
              placeholder="Friday Trivia"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={LIMITS.ROOM_TITLE_MAX}
              className="w-full h-11 px-3.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F172A] placeholder-[#64748B] text-sm focus:outline-none focus:border-[#4F46E5] focus:ring-2 focus:ring-[#4F46E5]/15 focus:bg-white"
            />
          </div>

          <div className="md:col-span-2">
            <label htmlFor="room-timer" className="block text-xs font-medium text-[#475569] mb-1.5">
              Timer (s)
            </label>
            <input
              id="room-timer"
              type="number"
              min={LIMITS.TIMER_MIN}
              max={LIMITS.TIMER_MAX}
              value={defaultTimerSec}
              onChange={(e) => setDefaultTimerSec(Number(e.target.value))}
              className="w-full h-11 px-3.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F172A] font-mono tabular-nums text-sm focus:outline-none focus:border-[#4F46E5] focus:ring-2 focus:ring-[#4F46E5]/15 focus:bg-white"
            />
          </div>

          <div className="md:col-span-3">
            <span className="block text-xs font-medium text-[#475569] mb-1.5">
              In-Class Mode
            </span>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg border border-[#CBD5E1] bg-[#F1F5F9] h-11">
              <button
                type="button"
                aria-pressed={displayMode === 'both'}
                onClick={() => setDisplayMode('both')}
                className={`text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  displayMode === 'both'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                All Screens
              </button>
              <button
                type="button"
                aria-pressed={displayMode === 'projector'}
                onClick={() => setDisplayMode('projector')}
                className={`inline-flex items-center justify-center gap-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  displayMode === 'projector'
                    ? 'bg-[#4F46E5] text-white shadow-xs'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                <Monitor className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                Projector
              </button>
            </div>
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={creating}
              className="w-full inline-flex items-center justify-center gap-2 h-11 px-4 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-60 text-sm font-semibold text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              {creating ? 'Creating...' : 'Create'}
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="border border-red-200 bg-red-50 rounded-lg px-4 py-3 text-xs text-red-700 flex items-center justify-between gap-3">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void loadRooms()}
              className="font-semibold underline underline-offset-2 cursor-pointer whitespace-nowrap shrink-0"
            >
              Retry
            </button>
          </div>
        )}
      </form>

      {/* Saved Rooms List */}
      <section className="space-y-4">
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="h-36 rounded-xl border border-[#E2E8F0] bg-white animate-pulse"
              />
            ))}
          </div>
        ) : rooms.length === 0 ? (
          <div className="border border-dashed border-[#CBD5E1] bg-white rounded-xl px-6 py-12 text-center">
            <p className="text-sm text-[#64748B]">
              {quotaReached
                ? 'Rooms could not be loaded right now. Try again after the daily reset.'
                : error
                ? 'Rooms could not be loaded. Use Retry above to try again.'
                : 'No rooms yet.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {rooms.map((room) => {
              const info = statusLabel(room.status);
              const StatusIcon = info.icon;
              return (
                <div
                  key={room.code}
                  className="border border-[#E2E8F0] bg-white rounded-xl p-5 flex flex-col justify-between gap-5 shadow-xs"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-medium ${info.color}`}
                      >
                        <StatusIcon className="w-3.5 h-3.5 shrink-0" />
                        {info.text}
                      </span>
                      <span className="font-mono tabular-nums text-xs font-semibold tracking-[0.16em] text-[#334155]">
                        {room.code}
                      </span>
                    </div>
                    <h3 className="text-base font-semibold text-[#0F172A] leading-snug truncate">
                      {room.title}
                    </h3>
                    <p className="text-xs text-[#64748B]">
                      {room.questionCount} {room.questionCount === 1 ? 'question' : 'questions'} ·{' '}
                      <span className="font-mono tabular-nums">{room.defaultTimerSec}s</span>
                      {room.displayMode === 'projector' && (
                        <>
                          {' · '}
                          <span className="text-[#4F46E5] font-medium">Projector</span>
                        </>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-3 border-t border-[#E2E8F0]">
                    <button
                      type="button"
                      onClick={() => onOpenRoom(room.code)}
                      className="inline-flex items-center gap-1.5 text-sm font-medium text-[#4F46E5] hover:text-[#4338CA] transition-colors cursor-pointer"
                    >
                      Open
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={duplicatingCode === room.code}
                        onClick={() => void handleDuplicate(room)}
                        title="Duplicate room"
                        aria-label={`Duplicate ${room.title}`}
                        className="p-2 rounded-lg text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Copy className="w-4 h-4" aria-hidden="true" />
                      </button>

                      {confirmDeleteCode === room.code ? (
                        <button
                          type="button"
                          onClick={() => void handleDelete(room.code)}
                          className="px-2.5 py-1.5 rounded-lg bg-red-50 text-red-700 hover:bg-red-100 text-xs font-medium cursor-pointer whitespace-nowrap"
                        >
                          Confirm
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteCode(room.code)}
                          title="Delete room"
                          aria-label={`Delete ${room.title}`}
                          className="p-2 rounded-lg text-[#475569] hover:text-red-700 hover:bg-red-50 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {pdfModalOpen && (
        <PdfQuizGeneratorModal
          mode="create-room"
          defaultTimerSec={defaultTimerSec}
          existingQuestionCount={0}
          onClose={() => setPdfModalOpen(false)}
          onConfirm={async ({ roomTitle, defaultTimerSec: timer, questions }) => {
            const room = await createRoom({
              hostId: user.uid,
              hostName,
              title: roomTitle,
              defaultTimerSec: timer,
              displayMode,
            });
            await saveQuestionsBatch(room.code, questions as QuestionDraft[], 0);
            setPdfModalOpen(false);
            onOpenRoom(room.code);
          }}
        />
      )}
    </main>
  );
}
