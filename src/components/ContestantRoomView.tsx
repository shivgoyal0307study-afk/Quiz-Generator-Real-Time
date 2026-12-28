import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Maximize2,
  Monitor,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  db,
  formatUserError,
  handleFirestoreError,
  isQuotaExceededError,
  OperationType,
} from '@/src/lib/firebase';
import {
  fetchRoomQuestions,
  recordCheatViolation,
  submitAnswer,
  updatePlayerDisplayName,
} from '@/src/lib/quizService';
import {
  clamp,
  FORMAT_CUE_MS,
  formatAvgResponse,
  formatSeconds,
  getOptionColor,
  getQuestionTypeLabel,
  LIMITS,
  sortLeaderboard,
} from '@/src/lib/quizUtils';
import { useAntiCheat } from '@/src/hooks/useAntiCheat';
import type { Answer, Player, Question, Room } from '@/src/types';
import { LeaderboardTable } from '@/src/components/LeaderboardTable';
import { PodiumView } from '@/src/components/PodiumView';

interface ContestantRoomViewProps {
  user: User;
  roomCode: string;
  onExit: () => void;
}

export function ContestantRoomView({ user, roomCode, onExit }: ContestantRoomViewProps) {
  const [room, setRoom] = useState<Room | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [players, setPlayers] = useState<Player[]>([]);
  const [myAnswers, setMyAnswers] = useState<Answer[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [lastSubmittedMs, setLastSubmittedMs] = useState<number | null>(null);

  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [warningOverlayOpen, setWarningOverlayOpen] = useState(false);
  const [warningReason, setWarningReason] = useState('');
  const violationInFlightRef = useRef(false);
  const questionsLoadedRef = useRef(false);

  useEffect(() => {
    questionsLoadedRef.current = false;
  }, [roomCode]);

  // Subscribe to room document
  useEffect(() => {
    const unsub = onSnapshot(
      doc(db, 'rooms', roomCode),
      (snap) => {
        if (!snap.exists()) {
          setRoom(null);
          setLoading(false);
          return;
        }
        setRoom(snap.data() as Room);
        setLoading(false);
      },
      (err) => {
        if (isQuotaExceededError(err)) {
          console.error('Firestore quota exceeded:', err);
          setSubmitError(formatUserError(err));
          setLoading(false);
          return;
        }
        handleFirestoreError(err, OperationType.GET, `rooms/${roomCode}`);
      },
    );
    return unsub;
  }, [roomCode]);

  // Subscribe to players and own answers
  useEffect(() => {
    const pUnsub = onSnapshot(
      query(collection(db, 'rooms', roomCode, 'players'), limit(100)),
      (snap) => {
        setPlayers(snap.docs.map((d) => d.data() as Player));
      },
      (err) => {
        if (isQuotaExceededError(err)) {
          console.error('Firestore quota exceeded:', err);
          setSubmitError(formatUserError(err));
          return;
        }
        handleFirestoreError(err, OperationType.LIST, `rooms/${roomCode}/players`);
      },
    );

    const aUnsub = onSnapshot(
      query(
        collection(db, 'rooms', roomCode, 'answers'),
        where('playerId', '==', user.uid),
        limit(100),
      ),
      (snap) => {
        setMyAnswers(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Answer, 'id'>),
          })),
        );
      },
      (err) => {
        if (isQuotaExceededError(err)) {
          console.error('Firestore quota exceeded:', err);
          setSubmitError(formatUserError(err));
          return;
        }
        handleFirestoreError(err, OperationType.LIST, `rooms/${roomCode}/answers`);
      },
    );

    return () => {
      pUnsub();
      aUnsub();
    };
  }, [roomCode, user.uid]);

  // Subscribe to questions live only in the lobby; freeze/fetch once after launch
  useEffect(() => {
    if (!room) return;

    if (room.status === 'lobby') {
      const qUnsub = onSnapshot(
        query(collection(db, 'rooms', roomCode, 'questions'), orderBy('orderIndex', 'asc'), limit(100)),
        (snap) => {
          questionsLoadedRef.current = true;
          setQuestions(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<Question, 'id'>),
            })),
          );
        },
        (err) => {
          if (isQuotaExceededError(err)) {
            console.error('Firestore quota exceeded:', err);
            setSubmitError(formatUserError(err));
            return;
          }
          handleFirestoreError(err, OperationType.LIST, `rooms/${roomCode}/questions`);
        },
      );
      return qUnsub;
    }

    if (!questionsLoadedRef.current) {
      let cancelled = false;
      void fetchRoomQuestions(roomCode)
        .then((fetched) => {
          if (cancelled) return;
          questionsLoadedRef.current = true;
          setQuestions(fetched);
        })
        .catch((err) => {
          if (cancelled) return;
          setSubmitError(formatUserError(err, 'Unable to load quiz questions.'));
        });
      return () => {
        cancelled = true;
      };
    }
  }, [roomCode, room?.status]);

  const myPlayer = useMemo(
    () => players.find((p) => p.uid === user.uid),
    [players, user.uid],
  );

  useEffect(() => {
    if (myPlayer && !editingName) {
      setNameInput(myPlayer.displayName);
    }
  }, [myPlayer?.displayName, editingName]);

  useEffect(() => {
    setSelectedIndices([]);
    setSubmitError(null);
    setLastSubmittedMs(null);
  }, [room?.currentQuestionId, room?.currentQuestionIndex]);

  useEffect(() => {
    if (room?.status !== 'question_active') return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 100);
    return () => window.clearInterval(id);
  }, [room?.status, room?.currentQuestionId]);

  const currentQuestion = useMemo(() => {
    if (!room || room.currentQuestionIndex < 0) return undefined;
    return questions.find((q) => q.id === room.currentQuestionId) ?? questions[room.currentQuestionIndex];
  }, [room, questions]);

  const nextQuestion = useMemo(() => {
    if (!room) return undefined;
    const nextIdx = room.status === 'lobby' ? 0 : room.currentQuestionIndex + 1;
    return nextIdx >= 0 && nextIdx < questions.length ? questions[nextIdx] : undefined;
  }, [room, questions]);

  const myCurrentAnswer = useMemo(() => {
    if (!room || !currentQuestion) return undefined;
    return myAnswers.find(
      (a) => a.questionIndex === room.currentQuestionIndex && a.questionId === currentQuestion.id,
    );
  }, [myAnswers, room, currentQuestion]);

  const isForfeited = myPlayer?.status === 'forfeited';
  const isProjectorMode = room?.displayMode === 'projector';
  const monitoringEnabled = Boolean(
    room &&
      myPlayer &&
      !isForfeited &&
      (room.status === 'question_active' || room.status === 'question_reveal'),
  );

  const handleCheatViolation = useCallback(
    async (reason: string) => {
      if (!myPlayer || !room || violationInFlightRef.current || myPlayer.status === 'forfeited') {
        return;
      }
      violationInFlightRef.current = true;
      try {
        const result = await recordCheatViolation(room.code, myPlayer, reason);
        if (result === 'warned') {
          setWarningReason(reason);
          setWarningOverlayOpen(true);
        }
      } catch (err) {
        console.error('Failed to record integrity violation:', err);
      } finally {
        violationInFlightRef.current = false;
      }
    },
    [myPlayer, room],
  );

  const { blockedNotice, requestFullscreenSafe, rearmBaseline } = useAntiCheat({
    enabled: monitoringEnabled,
    warningOpen: warningOverlayOpen,
    isForfeited: Boolean(isForfeited),
    onViolation: (reason) => void handleCheatViolation(reason),
  });

  // Format cue window synced to questionStartedAt
  const { inFormatCue, cueProgress, remainingMs } = useMemo(() => {
    if (!room || room.status !== 'question_active') {
      return { inFormatCue: false, cueProgress: 1, remainingMs: 0 };
    }
    const durationMs = (room.currentQuestionTimerSec || room.defaultTimerSec) * 1000;
    const startMs = room.questionStartedAt?.toMillis();
    if (!startMs) {
      return { inFormatCue: true, cueProgress: 0, remainingMs: durationMs };
    }
    const elapsedSinceLaunch = Math.max(0, nowMs - startMs);
    if (elapsedSinceLaunch < FORMAT_CUE_MS) {
      return {
        inFormatCue: true,
        cueProgress: clamp(elapsedSinceLaunch / FORMAT_CUE_MS, 0, 1),
        remainingMs: durationMs,
      };
    }
    const questionElapsed = elapsedSinceLaunch - FORMAT_CUE_MS;
    return {
      inFormatCue: false,
      cueProgress: 1,
      remainingMs: Math.max(0, durationMs - questionElapsed),
    };
  }, [room, nowMs]);

  const remainingSec = remainingMs / 1000;
  const totalSec = room?.currentQuestionTimerSec || room?.defaultTimerSec || 15;
  const timerRatio = clamp(remainingMs / (totalSec * 1000), 0, 1);
  const timerColor =
    remainingSec <= 3 ? 'text-red-700' : remainingSec <= 5 ? 'text-amber-700' : 'text-[#0F172A]';
  const barColor =
    remainingSec <= 3 ? 'bg-red-500' : remainingSec <= 5 ? 'bg-amber-500' : 'bg-[#4F46E5]';

  const canSubmit =
    Boolean(room && currentQuestion && myPlayer) &&
    room?.status === 'question_active' &&
    !inFormatCue &&
    !isForfeited &&
    !myCurrentAnswer &&
    !warningOverlayOpen &&
    remainingMs > 0 &&
    !submitting;

  const handleConfirmSubmit = useCallback(
    async (indicesOverride?: number[]) => {
      if (!room || !currentQuestion || !canSubmit) return;
      const picks = indicesOverride ?? selectedIndices;
      if (picks.length === 0) {
        setSubmitError('Select at least one option.');
        return;
      }

      setSubmitting(true);
      setSubmitError(null);
      const startMs = room.questionStartedAt?.toMillis() ?? Date.now();
      const clientElapsed = Math.max(0, Date.now() - (startMs + FORMAT_CUE_MS));

      try {
        await submitAnswer(
          room.code,
          room.currentQuestionIndex,
          currentQuestion.id,
          user.uid,
          picks,
        );
        setLastSubmittedMs(clientElapsed);
      } catch (err) {
        setSubmitError(formatUserError(err, 'Unable to lock in your answer.'));
      } finally {
        setSubmitting(false);
      }
    },
    [room, currentQuestion, canSubmit, selectedIndices, user.uid],
  );

  const handleOptionPress = useCallback(
    (idx: number) => {
      if (!currentQuestion || !canSubmit) return;
      if (currentQuestion.type === 'multiple') {
        setSubmitError(null);
        setSelectedIndices((prev) =>
          prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx].sort((a, b) => a - b),
        );
      } else {
        setSelectedIndices([idx]);
        void handleConfirmSubmit([idx]);
      }
    },
    [currentQuestion, canSubmit, handleConfirmSubmit],
  );

  useEffect(() => {
    if (!canSubmit || !currentQuestion) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const num = parseInt(e.key, 10);
      if (num >= 1 && num <= currentQuestion.options.length) {
        e.preventDefault();
        handleOptionPress(num - 1);
      } else if (e.key === 'Enter' && currentQuestion.type === 'multiple' && selectedIndices.length > 0) {
        e.preventDefault();
        void handleConfirmSubmit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canSubmit, currentQuestion, handleOptionPress, handleConfirmSubmit, selectedIndices]);

  const handleAcknowledgeWarning = async () => {
    setWarningOverlayOpen(false);
    await requestFullscreenSafe();
    rearmBaseline();
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!room) return;
    try {
      await updatePlayerDisplayName(room.code, user.uid, nameInput);
      setEditingName(false);
    } catch (err) {
      setSubmitError(formatUserError(err, 'Could not update display name.'));
    }
  };

  const myRank = useMemo(() => {
    const idx = sortLeaderboard(players).findIndex((p) => p.uid === user.uid);
    return idx >= 0 ? idx + 1 : null;
  }, [players, user.uid]);

  if (loading) {
    return (
      <main className="max-w-4xl mx-auto px-5 sm:px-8 py-12">
        <div className="h-56 rounded-xl border border-[#E2E8F0] bg-white animate-pulse" />
      </main>
    );
  }

  if (!room) {
    return (
      <main className="max-w-lg mx-auto px-5 sm:px-8 py-20 text-center space-y-4">
        <h1 className="text-xl font-bold text-[#0F172A]">
          {submitError ? 'Unable to open room' : 'Room not found'}
        </h1>
        <p className="text-sm text-[#64748B]">
          {submitError ? (
            submitError
          ) : (
            <>
              Room <span className="font-mono">{roomCode}</span> is unavailable.
            </>
          )}
        </p>
        <button
          type="button"
          onClick={onExit}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] text-sm font-medium text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
      </main>
    );
  }

  if (isForfeited) {
    return (
      <main className="min-h-[calc(100vh-4rem)] flex items-center justify-center p-6">
        <div className="max-w-md w-full border border-red-200 bg-white rounded-2xl p-8 text-center space-y-5 shadow-sm">
          <div className="w-12 h-12 rounded-xl bg-red-50 text-red-700 flex items-center justify-center mx-auto">
            <Ban className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-2xl font-bold text-[#0F172A]">Forfeited</h1>
            <p className="text-sm text-[#64748B]">
              {myPlayer?.lastViolationReason || 'Second integrity violation.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-sm font-medium text-[#0F172A] cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Leave Room
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="max-w-4xl mx-auto px-5 sm:px-8 py-8 space-y-6 select-none">
      {/* Strike 1 Warning Modal */}
      {warningOverlayOpen && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/45 backdrop-blur-xs flex items-center justify-center p-6">
          <div className="max-w-md w-full border border-amber-200 bg-white rounded-2xl p-7 text-center space-y-5 shadow-xl">
            <div className="w-12 h-12 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-amber-700">Warning 1 of 2</p>
              <h2 className="text-xl font-bold text-[#0F172A]">Stay in this window</h2>
              <p className="text-sm text-[#475569]">
                {warningReason}. One more violation forfeits you.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleAcknowledgeWarning()}
              className="w-full h-11 rounded-lg bg-amber-500 hover:bg-amber-600 text-sm font-semibold text-white transition-colors cursor-pointer"
            >
              Return to Quiz
            </button>
          </div>
        </div>
      )}

      {blockedNotice && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 border border-amber-200 bg-amber-50 text-amber-800 text-xs font-medium px-4 py-2.5 rounded-lg shadow-sm whitespace-nowrap">
          {blockedNotice}
        </div>
      )}

      {/* Room Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E8F0] pb-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#64748B]">
            <span className="font-mono font-semibold text-[#334155] tracking-[0.14em]">
              {room.code}
            </span>
            <span aria-hidden="true">·</span>
            <span>{room.hostName}</span>
            {myRank && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">#{myRank}</span>
              </>
            )}
          </div>
          <h1 className="text-xl font-bold text-[#0F172A] truncate">{room.title}</h1>
        </div>

        <div className="flex items-center gap-4 text-xs shrink-0">
          {myPlayer?.status === 'warned' ? (
            <span className="inline-flex items-center gap-1.5 text-amber-700 font-medium">
              <AlertTriangle className="w-3.5 h-3.5" />
              Warning 1/2
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
              <ShieldCheck className="w-3.5 h-3.5" />
              Clean
            </span>
          )}
          <span className="font-mono tabular-nums text-sm font-semibold text-[#0F172A]">
            {(myPlayer?.score ?? 0).toLocaleString()} pts
          </span>
        </div>
      </div>

      {submitError && room.status !== 'question_active' && (
        <div
          role="alert"
          className="border border-amber-200 bg-amber-50 rounded-lg px-4 py-3 text-xs text-amber-800 flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{submitError}</span>
        </div>
      )}

      {/* PHASE: LOBBY */}
      {room.status === 'lobby' && (
        <div className="space-y-6">
          <div className="border border-[#E2E8F0] bg-white rounded-2xl p-6 sm:p-8 space-y-6 shadow-xs">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4F46E5]">
                  <Clock className="w-3.5 h-3.5" />
                  Waiting for host
                </div>
                <h2 className="text-2xl font-bold text-[#0F172A]">Lobby</h2>
                <p className="text-sm text-[#64748B]">
                  {players.length} joined · {room.questionCount} questions ·{' '}
                  <span className="font-mono tabular-nums">{room.defaultTimerSec}s</span>
                  {nextQuestion && (
                    <>
                      {' · '}Next: <strong className="text-[#0F172A]">{getQuestionTypeLabel(nextQuestion.type)}</strong>
                    </>
                  )}
                </p>
                {isProjectorMode && (
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4F46E5] pt-0.5">
                    <Monitor className="w-3.5 h-3.5 shrink-0" />
                    Questions &amp; options shown on projector
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() => void requestFullscreenSafe()}
                className="inline-flex items-center gap-2 h-10 px-4 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#0F172A] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                Fullscreen
              </button>
            </div>

            {editingName ? (
              <form onSubmit={handleSaveName} className="flex flex-wrap items-center gap-2.5">
                <input
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  maxLength={LIMITS.PLAYER_NAME_MAX}
                  className="h-10 px-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] text-sm text-[#0F172A] focus:outline-none focus:border-[#4F46E5] focus:bg-white"
                />
                <button
                  type="submit"
                  className="h-10 px-4 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] text-xs font-semibold text-white cursor-pointer"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setEditingName(false)}
                  className="h-10 px-3 rounded-lg border border-[#CBD5E1] bg-white text-xs text-[#475569] cursor-pointer"
                >
                  Cancel
                </button>
              </form>
            ) : (
              <div className="flex items-center gap-3 text-sm text-[#475569]">
                <span>
                  Playing as <strong className="text-[#0F172A]">{myPlayer?.displayName}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setEditingName(true)}
                  className="text-xs font-medium text-[#4F46E5] hover:text-[#4338CA] cursor-pointer"
                >
                  Edit
                </button>
              </div>
            )}

            <div className="flex items-center gap-2.5 text-xs text-[#475569] border-t border-[#E2E8F0] pt-4">
              <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                Leaving the tab, opening a side panel, or exiting fullscreen triggers 1 warning,
                then forfeit.
              </span>
            </div>
          </div>

          <div className="border border-[#E2E8F0] bg-white rounded-xl p-5 space-y-3 shadow-xs">
            <h3 className="text-sm font-semibold text-[#0F172A]">Players ({players.length})</h3>
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-[#475569]">
              {players.map((p) => (
                <span key={p.uid} className={p.uid === user.uid ? 'text-[#0F172A] font-medium' : ''}>
                  {p.displayName}
                  {p.uid === user.uid ? ' (You)' : ''}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* PHASE: QUESTION ACTIVE — FORMAT CUE */}
      {room.status === 'question_active' && currentQuestion && inFormatCue && (
        <div className="border border-[#E2E8F0] bg-white rounded-2xl p-10 sm:p-16 text-center space-y-6 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-[0.18em] text-[#64748B]">
            Question {room.currentQuestionIndex + 1} of {room.questionCount}
          </p>
          <div className="space-y-2">
            <p className="text-sm text-[#64748B]">Up Next</p>
            <h2 className="text-3xl sm:text-5xl font-bold tracking-tight text-[#4F46E5]">
              {getQuestionTypeLabel(currentQuestion.type)}
            </h2>
          </div>
          <div className="max-w-xs mx-auto h-1.5 rounded-full bg-[#E2E8F0] overflow-hidden">
            <div
              className="h-full bg-[#4F46E5] transition-all duration-100"
              style={{ width: `${cueProgress * 100}%` }}
            />
          </div>
        </div>
      )}

      {/* PHASE: QUESTION ACTIVE — LIVE QUESTION */}
      {room.status === 'question_active' && currentQuestion && !inFormatCue && (
        <div className="border border-[#E2E8F0] bg-white rounded-2xl p-6 sm:p-8 space-y-6 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="text-xs text-[#64748B]">
              <span className="font-mono tabular-nums text-[#0F172A] font-medium">
                Q{room.currentQuestionIndex + 1}/{room.questionCount}
              </span>
              <span className="mx-2" aria-hidden="true">·</span>
              <span className="font-medium text-[#4F46E5]">
                {getQuestionTypeLabel(currentQuestion.type)}
              </span>
            </div>
            <div className={`font-mono tabular-nums text-3xl font-bold ${timerColor}`}>
              {remainingSec.toFixed(1)}s
            </div>
          </div>

          <div className="h-2 rounded-full bg-[#F1F5F9] overflow-hidden">
            <div
              className={`h-full transition-all duration-100 ${barColor}`}
              style={{ width: `${timerRatio * 100}%` }}
            />
          </div>

          {isProjectorMode ? (
            <div className="text-center space-y-1.5 py-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4F46E5]">
                <Monitor className="w-3.5 h-3.5" />
                Projector Mode
              </div>
              <h2 className="text-2xl sm:text-3xl font-bold text-[#0F172A] leading-snug">
                Look at the projector
              </h2>
              <p className="text-sm text-[#64748B]">
                {currentQuestion.type === 'multiple'
                  ? 'Select all matching colors, then submit.'
                  : 'Tap the matching color.'}
              </p>
            </div>
          ) : (
            <h2 className="text-2xl sm:text-3xl font-bold text-[#0F172A] leading-snug text-balance">
              {currentQuestion.prompt}
            </h2>
          )}

          {myCurrentAnswer ? (
            <div className="border border-emerald-200 bg-emerald-50 rounded-xl p-6 text-center space-y-2">
              <CheckCircle2 className="w-7 h-7 text-emerald-700 mx-auto" />
              <h3 className="text-base font-semibold text-[#0F172A]">Answer submitted</h3>
              <p className="text-xs text-[#475569] font-mono tabular-nums">
                {lastSubmittedMs !== null ? `${formatSeconds(lastSubmittedMs)} · ` : ''}
                Waiting for reveal
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {isProjectorMode ? (
                <div className="grid grid-cols-2 gap-3 sm:gap-4">
                  {currentQuestion.options.map((_, idx) => {
                    const isPicked = selectedIndices.includes(idx);
                    const color = getOptionColor(idx);
                    const letter = String.fromCharCode(65 + idx);
                    return (
                      <button
                        key={idx}
                        type="button"
                        disabled={!canSubmit}
                        aria-label={`Option ${letter} — ${color.name}`}
                        aria-pressed={currentQuestion.type === 'multiple' ? isPicked : undefined}
                        onClick={() => handleOptionPress(idx)}
                        className={`min-h-[112px] sm:min-h-[136px] p-4 rounded-2xl border-2 flex flex-col items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shadow-xs ${
                          color.tileClass
                        } ${isPicked ? color.selectedRingClass : ''}`}
                      >
                        <span className="font-mono text-2xl sm:text-3xl font-extrabold leading-none flex items-center gap-2">
                          {isPicked && currentQuestion.type === 'multiple' && (
                            <Check className="w-6 h-6 stroke-[3]" />
                          )}
                          {letter}
                        </span>
                        <span className="text-sm sm:text-base font-semibold tracking-wide">
                          {color.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {currentQuestion.options.map((opt, idx) => {
                    const isPicked = selectedIndices.includes(idx);
                    return (
                      <button
                        key={idx}
                        type="button"
                        disabled={!canSubmit}
                        onClick={() => handleOptionPress(idx)}
                        className={`min-h-[60px] p-4 rounded-xl border text-left flex items-center gap-3.5 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                          isPicked
                            ? 'border-[#4F46E5] bg-[#EEF2FF] text-[#0F172A]'
                            : 'border-[#CBD5E1] bg-white hover:border-[#64748B] hover:bg-[#F8FAFC] text-[#0F172A]'
                        }`}
                      >
                        <span
                          className={`w-8 h-8 rounded-lg font-mono text-xs font-semibold flex items-center justify-center shrink-0 border ${
                            isPicked
                              ? 'border-[#4F46E5] bg-[#4F46E5] text-white'
                              : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]'
                          }`}
                        >
                          {isPicked && currentQuestion.type === 'multiple' ? (
                            <Check className="w-4 h-4" />
                          ) : (
                            String.fromCharCode(65 + idx)
                          )}
                        </span>
                        <span className="text-sm sm:text-base font-medium leading-snug">{opt}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {submitError && <p className="text-xs text-red-700">{submitError}</p>}

              {remainingMs <= 0 && (
                <p className="text-sm text-amber-700 text-center py-2">
                  Time&apos;s up — waiting for reveal.
                </p>
              )}

              {currentQuestion.type === 'multiple' && remainingMs > 0 && (
                <div className="flex items-center justify-between gap-4 pt-2">
                  <span className="text-xs text-[#64748B]">{selectedIndices.length} selected</span>
                  <button
                    type="button"
                    disabled={!canSubmit || selectedIndices.length === 0}
                    onClick={() => void handleConfirmSubmit()}
                    className="h-11 px-6 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-50 text-sm font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {submitting ? 'Submitting...' : 'Submit Answer'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* PHASE: QUESTION REVEAL */}
      {room.status === 'question_reveal' && currentQuestion && (
        <div className="space-y-6">
          <div
            className={`border rounded-2xl p-6 space-y-5 bg-white shadow-xs ${
              myPlayer?.lastQuestionCorrect ? 'border-emerald-300' : 'border-[#E2E8F0]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2.5">
                {myPlayer?.lastQuestionCorrect ? (
                  <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0" />
                ) : (
                  <XCircle className="w-6 h-6 text-red-700 shrink-0" />
                )}
                <div>
                  <h2 className="text-lg font-bold text-[#0F172A]">
                    {myPlayer?.lastQuestionCorrect
                      ? 'Correct'
                      : myCurrentAnswer
                      ? 'Incorrect'
                      : 'Time Expired'}
                  </h2>
                  {nextQuestion ? (
                    <p className="text-xs text-[#64748B]">
                      Next question:{' '}
                      <strong className="text-[#4F46E5]">
                        {getQuestionTypeLabel(nextQuestion.type)}
                      </strong>
                    </p>
                  ) : (
                    <p className="text-xs text-[#64748B]">Final question completed</p>
                  )}
                </div>
              </div>
              <div className="text-right font-mono tabular-nums">
                <p
                  className={`text-2xl font-bold ${
                    myPlayer?.lastQuestionCorrect ? 'text-emerald-700' : 'text-[#64748B]'
                  }`}
                >
                  +{myPlayer?.lastQuestionPoints ?? 0} pts
                </p>
              </div>
            </div>

            <div className={isProjectorMode ? 'grid grid-cols-2 gap-2.5' : 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'}>
              {currentQuestion.options.map((opt, idx) => {
                const isRight = room.revealedCorrectIndices.includes(idx);
                const iPicked = myCurrentAnswer?.selectedIndices.includes(idx);
                const color = getOptionColor(idx);
                const letter = String.fromCharCode(65 + idx);
                if (isProjectorMode) {
                  return (
                    <div
                      key={idx}
                      className={`rounded-xl border px-3.5 py-3 text-sm flex items-center justify-between gap-2 ${
                        isRight
                          ? 'border-emerald-300 bg-emerald-50 text-[#0F172A]'
                          : iPicked
                          ? 'border-red-200 bg-red-50 text-[#0F172A]'
                          : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 min-w-0 font-semibold">
                        <span
                          className={`w-7 h-7 rounded-md font-mono text-xs font-bold flex items-center justify-center shrink-0 border ${color.badgeClass}`}
                        >
                          {letter}
                        </span>
                        <span className="truncate">{color.name}</span>
                      </span>
                      {isRight ? (
                        <span className="text-xs font-semibold text-emerald-700 shrink-0">Correct</span>
                      ) : iPicked ? (
                        <span className="text-xs font-semibold text-red-700 shrink-0">Your pick</span>
                      ) : null}
                    </div>
                  );
                }
                return (
                  <div
                    key={idx}
                    className={`rounded-lg border px-4 py-3 text-sm flex items-center justify-between gap-2 ${
                      isRight
                        ? 'border-emerald-300 bg-emerald-50 text-[#0F172A]'
                        : iPicked
                        ? 'border-red-200 bg-red-50 text-[#0F172A]'
                        : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]'
                    }`}
                  >
                    <span className="truncate">{opt}</span>
                    {isRight ? (
                      <span className="text-xs font-medium text-emerald-700 shrink-0">Correct</span>
                    ) : iPicked ? (
                      <span className="text-xs font-medium text-red-700 shrink-0">Your pick</span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-base font-semibold text-[#0F172A]">Standings</h3>
            <LeaderboardTable players={players} highlightUid={user.uid} showLastRound />
          </div>
        </div>
      )}

      {/* PHASE: FINISHED */}
      {room.status === 'finished' && (
        <div className="space-y-8">
          <div className="text-center space-y-2">
            <p className="text-xs font-medium text-[#64748B]">Final Results</p>
            <h2 className="text-3xl font-bold text-[#0F172A]">{room.title}</h2>
            {myPlayer && (
              <p className="text-sm text-[#475569] font-mono tabular-nums">
                #{myRank ?? '—'} · {myPlayer.score.toLocaleString()} pts ·{' '}
                {myPlayer.correctCount}/{myPlayer.answeredCount} · {formatAvgResponse(myPlayer)}
              </p>
            )}
          </div>

          <PodiumView players={players} />

          <LeaderboardTable players={players} highlightUid={user.uid} />

          <div className="text-center pt-2">
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-sm font-medium text-[#0F172A] cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              Back
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
