import { useEffect, useMemo, useRef, useState } from 'react';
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
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FileUp,
  Flag,
  Monitor,
  Pencil,
  Play,
  Plus,
  Settings2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  db,
  formatUserError,
  handleFirestoreError,
  isQuotaExceededError,
  OperationType,
} from '@/src/lib/firebase';
import {
  deleteQuestion,
  duplicateRoom,
  fetchRoomQuestionsAndKeys,
  finishQuiz,
  hostForfeitPlayer,
  launchQuestion,
  reorderQuestions,
  revealQuestion,
  saveQuestion,
  saveQuestionsBatch,
  updateRoomSettings,
} from '@/src/lib/quizService';
import {
  clamp,
  exportLeaderboardCsv,
  FORMAT_CUE_MS,
  getOptionColor,
  getQuestionTypeLabel,
  LIMITS,
} from '@/src/lib/quizUtils';
import type {
  Answer,
  Player,
  Question,
  QuestionDraft,
  QuestionKey,
  QuestionType,
  Room,
  RoomDisplayMode,
} from '@/src/types';
import { LeaderboardTable } from '@/src/components/LeaderboardTable';
import { PodiumView } from '@/src/components/PodiumView';
import { PdfQuizGeneratorModal } from '@/src/components/PdfQuizGeneratorModal';

interface HostRoomViewProps {
  user: User;
  roomCode: string;
  onBack: () => void;
  onOpenRoom: (roomCode: string) => void;
}

function makeDefaultDraft(type: QuestionType, defaultTimerSec: number): QuestionDraft {
  if (type === 'true_false') {
    return {
      type,
      prompt: '',
      options: ['True', 'False'],
      correctIndices: [0],
      timeLimitSec: defaultTimerSec,
    };
  }
  if (type === 'multiple') {
    return {
      type,
      prompt: '',
      options: ['', '', '', ''],
      correctIndices: [0, 1],
      timeLimitSec: defaultTimerSec,
    };
  }
  return {
    type,
    prompt: '',
    options: ['', '', '', ''],
    correctIndices: [0],
    timeLimitSec: defaultTimerSec,
  };
}

export function HostRoomView({
  user,
  roomCode,
  onBack,
  onOpenRoom,
}: HostRoomViewProps) {
  const [room, setRoom] = useState<Room | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [keysMap, setKeysMap] = useState<Record<string, QuestionKey>>({});
  const [players, setPlayers] = useState<Player[]>([]);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTitle, setSettingsTitle] = useState('');
  const [settingsTimer, setSettingsTimer] = useState(15);
  const [settingsDisplayMode, setSettingsDisplayMode] = useState<RoomDisplayMode>('both');

  const [draft, setDraft] = useState<QuestionDraft>(() => makeDefaultDraft('mcq', 15));
  const [editingOrderIndex, setEditingOrderIndex] = useState<number | undefined>(undefined);
  const [formError, setFormError] = useState<string | null>(null);
  const [savingQ, setSavingQ] = useState(false);
  const [pdfModalOpen, setPdfModalOpen] = useState(false);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const questionsLoadedRef = useRef(false);

  useEffect(() => {
    questionsLoadedRef.current = false;
  }, [roomCode]);

  useEffect(() => {
    const path = `rooms/${roomCode}`;
    const unsub = onSnapshot(
      doc(db, 'rooms', roomCode),
      (snap) => {
        if (!snap.exists()) {
          setRoom(null);
          setLoading(false);
          return;
        }
        const data = snap.data() as Room;
        setRoom(data);
        setSettingsTitle((prev) => (prev ? prev : data.title));
        setSettingsTimer((prev) => (prev ? prev : data.defaultTimerSec));
        setSettingsDisplayMode(data.displayMode ?? 'both');
        setLoading(false);
      },
      (err) => {
        if (isQuotaExceededError(err)) {
          console.error('Firestore quota exceeded:', err);
          setActionError(formatUserError(err));
          setLoading(false);
          return;
        }
        handleFirestoreError(err, OperationType.GET, path);
      },
    );
    return unsub;
  }, [roomCode]);

  // Keep player roster live throughout the session
  useEffect(() => {
    if (!room || room.hostId !== user.uid) return;

    const pUnsub = onSnapshot(
      query(collection(db, 'rooms', roomCode, 'players'), limit(100)),
      (snap) => {
        setPlayers(snap.docs.map((d) => d.data() as Player));
      },
      (err) => {
        if (isQuotaExceededError(err)) {
          console.error('Firestore quota exceeded:', err);
          setActionError(formatUserError(err));
          return;
        }
        handleFirestoreError(err, OperationType.LIST, `rooms/${roomCode}/players`);
      },
    );

    return pUnsub;
  }, [roomCode, room?.hostId, user.uid]);

  // Listen to questions and answer keys live only in the lobby; freeze/read once after launch
  useEffect(() => {
    if (!room || room.hostId !== user.uid) return;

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
            setActionError(formatUserError(err));
            return;
          }
          handleFirestoreError(err, OperationType.LIST, `rooms/${roomCode}/questions`);
        },
      );

      const kUnsub = onSnapshot(
        query(collection(db, 'rooms', roomCode, 'questionKeys'), limit(100)),
        (snap) => {
          const next: Record<string, QuestionKey> = {};
          snap.docs.forEach((d) => {
            next[d.id] = {
              id: d.id,
              ...(d.data() as Omit<QuestionKey, 'id'>),
            };
          });
          setKeysMap(next);
        },
        (err) => {
          if (isQuotaExceededError(err)) {
            console.error('Firestore quota exceeded:', err);
            setActionError(formatUserError(err));
            return;
          }
          handleFirestoreError(err, OperationType.LIST, `rooms/${roomCode}/questionKeys`);
        },
      );

      return () => {
        qUnsub();
        kUnsub();
      };
    }

    if (!questionsLoadedRef.current) {
      let cancelled = false;
      void fetchRoomQuestionsAndKeys(roomCode)
        .then(({ questions: fetchedQ, keysMap: fetchedK }) => {
          if (cancelled) return;
          questionsLoadedRef.current = true;
          setQuestions(fetchedQ);
          setKeysMap(fetchedK);
        })
        .catch((err) => {
          if (cancelled) return;
          setActionError(formatUserError(err, 'Unable to load quiz questions.'));
        });
      return () => {
        cancelled = true;
      };
    }
  }, [roomCode, room?.hostId, room?.status, user.uid]);

  // Scope live answers listener to the current active/reveal question only
  const activeAnswerQuestionIndex =
    room &&
    (room.status === 'question_active' || room.status === 'question_reveal') &&
    room.currentQuestionIndex >= 0
      ? room.currentQuestionIndex
      : -1;

  useEffect(() => {
    if (!room || room.hostId !== user.uid || activeAnswerQuestionIndex < 0) {
      setAnswers([]);
      return;
    }

    setAnswers([]);
    const aUnsub = onSnapshot(
      query(
        collection(db, 'rooms', roomCode, 'answers'),
        where('questionIndex', '==', activeAnswerQuestionIndex),
        limit(100),
      ),
      (snap) => {
        setAnswers(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Answer, 'id'>),
          })),
        );
      },
      (err) => {
        if (isQuotaExceededError(err)) {
          console.error('Firestore quota exceeded:', err);
          setActionError(formatUserError(err));
          return;
        }
        handleFirestoreError(err, OperationType.LIST, `rooms/${roomCode}/answers`);
      },
    );

    return aUnsub;
  }, [roomCode, room?.hostId, user.uid, activeAnswerQuestionIndex]);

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

  const currentRoundAnswers = useMemo(() => {
    if (!room || !currentQuestion) return [];
    return answers.filter(
      (a) => a.questionIndex === room.currentQuestionIndex && a.questionId === currentQuestion.id,
    );
  }, [answers, room, currentQuestion]);

  const answeredPlayerIds = useMemo(
    () => new Set(currentRoundAnswers.map((a) => a.playerId)),
    [currentRoundAnswers],
  );

  const activePlayers = useMemo(
    () => players.filter((p) => p.status !== 'forfeited'),
    [players],
  );
  const warnedPlayers = useMemo(() => players.filter((p) => p.status === 'warned'), [players]);
  const forfeitedPlayers = useMemo(
    () => players.filter((p) => p.status === 'forfeited'),
    [players],
  );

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
    return {
      inFormatCue: false,
      cueProgress: 1,
      remainingMs: Math.max(0, durationMs - (elapsedSinceLaunch - FORMAT_CUE_MS)),
    };
  }, [room, nowMs]);

  const remainingSec = remainingMs / 1000;
  const totalSec = room?.currentQuestionTimerSec || room?.defaultTimerSec || 15;
  const timerRatio = clamp(remainingMs / (totalSec * 1000), 0, 1);
  const timerColor =
    remainingSec <= 3 ? 'text-red-700' : remainingSec <= 5 ? 'text-amber-700' : 'text-[#0F172A]';
  const barColor =
    remainingSec <= 3 ? 'bg-red-500' : remainingSec <= 5 ? 'bg-amber-500' : 'bg-[#4F46E5]';

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!room) return;
    setActionError(null);
    setActionBusy(true);
    try {
      await updateRoomSettings(room.code, {
        title: settingsTitle,
        defaultTimerSec: settingsTimer,
        displayMode: settingsDisplayMode,
      });
      setSettingsOpen(false);
    } catch (err) {
      setActionError(formatUserError(err, 'Unable to save settings.'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleTypeChange = (nextType: QuestionType) => {
    setFormError(null);
    const defaultTimer = room?.defaultTimerSec ?? 15;
    if (nextType === 'true_false') {
      setDraft({
        id: draft.id,
        type: 'true_false',
        prompt: draft.prompt,
        options: ['True', 'False'],
        correctIndices: [0],
        timeLimitSec: draft.timeLimitSec || defaultTimer,
      });
    } else {
      const baseOptions = draft.type === 'true_false' ? ['', '', '', ''] : [...draft.options];
      const nextCorrect =
        nextType === 'mcq'
          ? [draft.correctIndices[0] ?? 0]
          : draft.correctIndices.length >= 2
          ? draft.correctIndices
          : [0, 1];
      setDraft({
        id: draft.id,
        type: nextType,
        prompt: draft.prompt,
        options: baseOptions.length >= 2 ? baseOptions : ['', ''],
        correctIndices: nextCorrect,
        timeLimitSec: draft.timeLimitSec || defaultTimer,
      });
    }
  };

  const toggleCorrectIndex = (idx: number) => {
    setFormError(null);
    if (draft.type === 'multiple') {
      const exists = draft.correctIndices.includes(idx);
      const next = exists
        ? draft.correctIndices.filter((i) => i !== idx)
        : [...draft.correctIndices, idx].sort((a, b) => a - b);
      setDraft({ ...draft, correctIndices: next });
    } else {
      setDraft({ ...draft, correctIndices: [idx] });
    }
  };

  const handleAddOption = () => {
    if (draft.options.length >= LIMITS.OPTIONS_MAX) return;
    setDraft({ ...draft, options: [...draft.options, ''] });
  };

  const handleRemoveOption = (idx: number) => {
    if (draft.options.length <= LIMITS.OPTIONS_MIN) return;
    const nextOptions = draft.options.filter((_, i) => i !== idx);
    const nextCorrect = draft.correctIndices
      .filter((i) => i !== idx)
      .map((i) => (i > idx ? i - 1 : i));
    setDraft({
      ...draft,
      options: nextOptions,
      correctIndices: nextCorrect.length > 0 ? nextCorrect : [0],
    });
  };

  const handleSubmitQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!room) return;
    setFormError(null);
    setSavingQ(true);
    try {
      await saveQuestion(room.code, draft, questions.length, editingOrderIndex);
      setDraft(makeDefaultDraft(draft.type, room.defaultTimerSec));
      setEditingOrderIndex(undefined);
    } catch (err) {
      setFormError(formatUserError(err, 'Unable to save question.'));
    } finally {
      setSavingQ(false);
    }
  };

  const handleEditQuestion = (q: Question) => {
    const key = keysMap[q.id];
    setFormError(null);
    setEditingOrderIndex(q.orderIndex);
    setDraft({
      id: q.id,
      type: q.type,
      prompt: q.prompt,
      options: [...q.options],
      correctIndices: key ? [...key.correctIndices] : [0],
      timeLimitSec: q.timeLimitSec,
    });
  };

  const handleDeleteQuestion = async (questionId: string) => {
    if (!room) return;
    setActionError(null);
    try {
      const remaining = questions.filter((q) => q.id !== questionId);
      await deleteQuestion(room.code, questionId, remaining);
      if (draft.id === questionId) {
        setDraft(makeDefaultDraft('mcq', room.defaultTimerSec));
        setEditingOrderIndex(undefined);
      }
    } catch (err) {
      setActionError(formatUserError(err, 'Unable to delete question.'));
    }
  };

  const handleMoveQuestion = async (index: number, delta: -1 | 1) => {
    if (!room) return;
    const target = index + delta;
    if (target < 0 || target >= questions.length) return;
    const next = [...questions];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    try {
      await reorderQuestions(room.code, next);
    } catch (err) {
      setActionError(formatUserError(err, 'Unable to reorder questions.'));
    }
  };

  const handleLaunchQuestion = async (idx: number) => {
    if (!room) return;
    const q = questions[idx];
    if (!q) return;
    setActionError(null);
    setActionBusy(true);
    try {
      await launchQuestion(room.code, q, idx, room.defaultTimerSec);
    } catch (err) {
      setActionError(formatUserError(err, 'Unable to launch question.'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleReveal = async () => {
    if (!room || !currentQuestion) return;
    setActionError(null);
    setActionBusy(true);
    try {
      await revealQuestion(
        room.code,
        room,
        currentQuestion,
        keysMap[currentQuestion.id],
        players,
        currentRoundAnswers,
      );
    } catch (err) {
      setActionError(formatUserError(err, 'Unable to reveal answer.'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleFinish = async () => {
    if (!room) return;
    setActionError(null);
    setActionBusy(true);
    try {
      await finishQuiz(room.code);
    } catch (err) {
      setActionError(formatUserError(err, 'Unable to finish quiz.'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleDuplicateDeck = async () => {
    if (!room) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const cloned = await duplicateRoom(room, user.uid, room.hostName);
      onOpenRoom(cloned.code);
    } catch (err) {
      setActionError(formatUserError(err, 'Unable to duplicate deck.'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleManualForfeit = async (player: Player) => {
    if (!room) return;
    setActionError(null);
    try {
      await hostForfeitPlayer(room.code, player.uid, 'Forfeited by host');
    } catch (err) {
      setActionError(formatUserError(err, 'Unable to forfeit contestant.'));
    }
  };

  if (loading) {
    return (
      <main className="max-w-7xl mx-auto px-5 sm:px-8 py-12">
        <div className="h-48 rounded-xl border border-[#E2E8F0] bg-white animate-pulse" />
      </main>
    );
  }

  if (!room || room.hostId !== user.uid) {
    return (
      <main className="max-w-xl mx-auto px-5 sm:px-8 py-20 text-center space-y-4">
        <h1 className="text-xl font-bold text-[#0F172A]">
          {actionError ? 'Unable to open room' : 'Room unavailable'}
        </h1>
        {actionError && (
          <p className="text-sm text-[#64748B]">{actionError}</p>
        )}
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] text-sm font-medium text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
      </main>
    );
  }

  const nextIndex = room.currentQuestionIndex + 1;
  const hasNextQuestion = nextIndex < questions.length;
  const nextQ = hasNextQuestion ? questions[nextIndex] : undefined;
  const firstQ = questions[0];
  const optionCounts = currentQuestion
    ? currentQuestion.options.map(
        (_, idx) => currentRoundAnswers.filter((a) => a.selectedIndices.includes(idx)).length,
      )
    : [];

  return (
    <main className="max-w-7xl mx-auto px-5 sm:px-8 py-8 space-y-6">
      {/* Control Header */}
      <div className="border border-[#E2E8F0] bg-white rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-5 shadow-xs">
        <div className="space-y-2 min-w-0">
          <div className="flex flex-wrap items-center gap-3 text-xs text-[#64748B]">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1 hover:text-[#0F172A] transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Rooms
            </button>
            <span aria-hidden="true">·</span>
            <span>{questions.length} questions</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{room.defaultTimerSec}s</span>
            <span aria-hidden="true">·</span>
            <span>{players.length} joined</span>
            {room.displayMode === 'projector' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 font-medium text-[#4F46E5]">
                  <Monitor className="w-3.5 h-3.5" aria-hidden="true" />
                  Projector
                </span>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] truncate">
              {room.title}
            </h1>
            <button
              type="button"
              onClick={() => void handleCopyCode()}
              title="Copy room code"
              aria-label={`Copy room code ${room.code}`}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#F1F5F9] font-mono text-sm font-semibold tracking-[0.2em] text-[#0F172A] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {room.code}
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-[#475569]" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {room.status === 'lobby' && (
            <>
              <button
                type="button"
                onClick={() => setPdfModalOpen(true)}
                className="inline-flex items-center gap-2 h-10 px-3.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#0F172A] transition-colors cursor-pointer whitespace-nowrap"
              >
                <FileUp className="w-4 h-4 text-[#4F46E5]" />
                Import Gemini
              </button>
              <button
                type="button"
                onClick={() => {
                  setSettingsTitle(room.title);
                  setSettingsTimer(room.defaultTimerSec);
                  setSettingsDisplayMode(room.displayMode ?? 'both');
                  setSettingsOpen((v) => !v);
                }}
                className="inline-flex items-center gap-2 h-10 px-3.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#0F172A] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Settings2 className="w-4 h-4" />
                Settings
              </button>
              <button
                type="button"
                disabled={actionBusy || questions.length === 0}
                onClick={() => void handleLaunchQuestion(0)}
                className="inline-flex items-center gap-2 h-10 px-5 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-50 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                <Play className="w-4 h-4" />
                {firstQ ? `Start Q1 · ${getQuestionTypeLabel(firstQ.type)}` : 'Start Quiz'}
              </button>
            </>
          )}

          {room.status === 'question_active' && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleReveal()}
              className="inline-flex items-center gap-2 h-10 px-5 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-50 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <Eye className="w-4 h-4" />
              Reveal Answer
            </button>
          )}

          {room.status === 'question_reveal' && (
            <>
              {hasNextQuestion && nextQ && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleLaunchQuestion(nextIndex)}
                  className="inline-flex items-center gap-2 h-10 px-5 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-50 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                >
                  {`Next: Q${nextIndex + 1} · ${getQuestionTypeLabel(nextQ.type)}`}
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleFinish()}
                className={`inline-flex items-center gap-2 h-10 px-4 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  hasNextQuestion
                    ? 'border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-[#0F172A]'
                    : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                }`}
              >
                <Flag className="w-4 h-4" />
                Finish
              </button>
            </>
          )}

          {room.status === 'finished' && (
            <>
              <button
                type="button"
                onClick={() => exportLeaderboardCsv(room.title, room.code, players)}
                className="inline-flex items-center gap-2 h-10 px-4 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#0F172A] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                Export CSV
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleDuplicateDeck()}
                className="inline-flex items-center gap-2 h-10 px-4 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-50 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                <Copy className="w-4 h-4" />
                Host Again
              </button>
            </>
          )}
        </div>
      </div>

      {/* Settings Panel */}
      {settingsOpen && room.status === 'lobby' && (
        <form
          onSubmit={handleSaveSettings}
          className="border border-[#E2E8F0] bg-white rounded-xl p-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-end shadow-xs"
        >
          <div className="md:col-span-5">
            <label htmlFor="edit-title" className="block text-xs font-medium text-[#475569] mb-1.5">
              Room Title
            </label>
            <input
              id="edit-title"
              type="text"
              value={settingsTitle}
              onChange={(e) => setSettingsTitle(e.target.value)}
              maxLength={LIMITS.ROOM_TITLE_MAX}
              className="w-full h-10 px-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] text-sm text-[#0F172A] focus:outline-none focus:border-[#4F46E5] focus:bg-white"
            />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="edit-timer" className="block text-xs font-medium text-[#475569] mb-1.5">
              Timer (s)
            </label>
            <input
              id="edit-timer"
              type="number"
              min={LIMITS.TIMER_MIN}
              max={LIMITS.TIMER_MAX}
              value={settingsTimer}
              onChange={(e) => setSettingsTimer(Number(e.target.value))}
              className="w-full h-10 px-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] font-mono tabular-nums text-sm text-[#0F172A] focus:outline-none focus:border-[#4F46E5] focus:bg-white"
            />
          </div>
          <div className="md:col-span-3">
            <span className="block text-xs font-medium text-[#475569] mb-1.5">In-Class Mode</span>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg border border-[#CBD5E1] bg-[#F1F5F9] h-10">
              <button
                type="button"
                aria-pressed={settingsDisplayMode === 'both'}
                onClick={() => setSettingsDisplayMode('both')}
                className={`text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  settingsDisplayMode === 'both'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                All Screens
              </button>
              <button
                type="button"
                aria-pressed={settingsDisplayMode === 'projector'}
                onClick={() => setSettingsDisplayMode('projector')}
                className={`inline-flex items-center justify-center gap-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  settingsDisplayMode === 'projector'
                    ? 'bg-[#4F46E5] text-white shadow-xs'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                <Monitor className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                Projector
              </button>
            </div>
          </div>
          <div className="md:col-span-2 flex gap-2">
            <button
              type="submit"
              disabled={actionBusy}
              className="flex-1 h-10 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] text-xs font-semibold text-white cursor-pointer"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              className="h-10 px-3 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs text-[#334155] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {actionError && (
        <div className="border border-red-200 bg-red-50 rounded-lg px-4 py-3 text-xs text-red-700 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          {actionError}
        </div>
      )}

      {/* Integrity Strip */}
      {(warnedPlayers.length > 0 || forfeitedPlayers.length > 0) && room.status !== 'finished' && (
        <div className="border border-amber-200 bg-amber-50/70 rounded-xl px-5 py-3 flex flex-wrap items-center gap-4 text-xs">
          {warnedPlayers.length > 0 && (
            <span className="inline-flex items-center gap-1.5 text-amber-700 font-medium">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              Warned: {warnedPlayers.map((p) => p.displayName).join(', ')}
            </span>
          )}
          {forfeitedPlayers.length > 0 && (
            <span className="inline-flex items-center gap-1.5 text-red-700 font-medium">
              <Ban className="w-4 h-4 shrink-0" />
              Forfeited: {forfeitedPlayers.map((p) => p.displayName).join(', ')}
            </span>
          )}
        </div>
      )}

      {/* PHASE: LOBBY */}
      {room.status === 'lobby' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 space-y-6">
            <form
              onSubmit={handleSubmitQuestion}
              className="border border-[#E2E8F0] bg-white rounded-xl p-6 space-y-5 shadow-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-[#0F172A]">
                  {draft.id ? 'Edit Question' : 'Add Question'}
                </h2>
                <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#F1F5F9] border border-[#E2E8F0]">
                  {(['mcq', 'true_false', 'multiple'] as QuestionType[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => handleTypeChange(t)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                        draft.type === t
                          ? 'bg-white text-[#0F172A] shadow-xs'
                          : 'text-[#64748B] hover:text-[#0F172A]'
                      }`}
                    >
                      {getQuestionTypeLabel(t)}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="q-prompt" className="block text-xs font-medium text-[#475569] mb-1.5">
                  Prompt
                </label>
                <textarea
                  id="q-prompt"
                  rows={2}
                  value={draft.prompt}
                  onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
                  maxLength={LIMITS.PROMPT_MAX}
                  placeholder="Write question..."
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] text-sm text-[#0F172A] placeholder-[#64748B] focus:outline-none focus:border-[#4F46E5] focus:ring-2 focus:ring-[#4F46E5]/15 focus:bg-white"
                />
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[#475569]">
                    Options{' '}
                    <span className="text-[#64748B] font-normal">
                      ({draft.type === 'multiple' ? '2+ correct' : '1 correct'})
                    </span>
                  </span>
                  {draft.type !== 'true_false' && draft.options.length < LIMITS.OPTIONS_MAX && (
                    <button
                      type="button"
                      onClick={handleAddOption}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#4F46E5] hover:text-[#4338CA] cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Option
                    </button>
                  )}
                </div>

                {draft.options.map((opt, idx) => {
                  const isSelected = draft.correctIndices.includes(idx);
                  return (
                    <div key={idx} className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => toggleCorrectIndex(idx)}
                        aria-label={`Mark option ${idx + 1} as correct`}
                        className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                            : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#64748B] hover:border-[#94A3B8]'
                        }`}
                      >
                        {isSelected ? (
                          <Check className="w-4 h-4" />
                        ) : (
                          <span className="font-mono text-xs">{String.fromCharCode(65 + idx)}</span>
                        )}
                      </button>

                      <input
                        type="text"
                        value={opt}
                        disabled={draft.type === 'true_false'}
                        onChange={(e) => {
                          const next = [...draft.options];
                          next[idx] = e.target.value;
                          setDraft({ ...draft, options: next });
                        }}
                        maxLength={LIMITS.OPTION_MAX}
                        placeholder={`Option ${String.fromCharCode(65 + idx)}`}
                        className="flex-1 h-10 px-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] disabled:text-[#334155] text-sm text-[#0F172A] placeholder-[#64748B] focus:outline-none focus:border-[#4F46E5] focus:bg-white"
                      />

                      {draft.type !== 'true_false' && draft.options.length > LIMITS.OPTIONS_MIN && (
                        <button
                          type="button"
                          onClick={() => handleRemoveOption(idx)}
                          aria-label={`Remove option ${idx + 1}`}
                          className="p-2 rounded-lg text-[#64748B] hover:text-red-700 hover:bg-red-50 cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2 border-t border-[#E2E8F0]">
                <div className="flex items-center gap-3">
                  <label htmlFor="q-timer" className="text-xs font-medium text-[#475569] whitespace-nowrap">
                    Timer (s)
                  </label>
                  <input
                    id="q-timer"
                    type="number"
                    min={LIMITS.TIMER_MIN}
                    max={LIMITS.TIMER_MAX}
                    value={draft.timeLimitSec}
                    onChange={(e) =>
                      setDraft({ ...draft, timeLimitSec: Number(e.target.value) })
                    }
                    className="w-20 h-9 px-2.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] font-mono tabular-nums text-sm text-[#0F172A] focus:outline-none focus:border-[#4F46E5] focus:bg-white"
                  />
                </div>

                <div className="flex items-center gap-2">
                  {draft.id && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraft(makeDefaultDraft('mcq', room.defaultTimerSec));
                        setEditingOrderIndex(undefined);
                        setFormError(null);
                      }}
                      className="h-10 px-4 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#334155] cursor-pointer"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={savingQ}
                    className="inline-flex items-center gap-2 h-10 px-5 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-50 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4" />
                    {savingQ ? 'Saving...' : draft.id ? 'Update' : 'Add Question'}
                  </button>
                </div>
              </div>

              {formError && <p className="text-xs text-red-700">{formError}</p>}
            </form>

            {/* Saved Questions Deck */}
            <div className="space-y-3">
              <h2 className="text-base font-semibold text-[#0F172A]">
                Questions ({questions.length})
              </h2>

              {questions.length === 0 ? (
                <div className="border border-dashed border-[#CBD5E1] bg-white rounded-xl px-6 py-10 text-center">
                  <p className="text-sm text-[#64748B]">No questions yet.</p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {questions.map((q, idx) => {
                    const correct = keysMap[q.id]?.correctIndices ?? [];
                    return (
                      <div
                        key={q.id}
                        className="border border-[#E2E8F0] bg-white rounded-xl p-4 flex items-start justify-between gap-4 shadow-xs"
                      >
                        <div className="space-y-2 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B]">
                            <span className="font-mono tabular-nums text-[#0F172A] font-medium">
                              Q{idx + 1}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#4F46E5] font-medium">
                              {getQuestionTypeLabel(q.type)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">{q.timeLimitSec}s</span>
                          </div>
                          <p className="text-sm font-medium text-[#0F172A] leading-snug">
                            {q.prompt}
                          </p>
                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#64748B]">
                            {q.options.map((o, oIdx) => {
                              const isRight = correct.includes(oIdx);
                              return (
                                <span
                                  key={oIdx}
                                  className={isRight ? 'text-emerald-700 font-medium' : ''}
                                >
                                  {String.fromCharCode(65 + oIdx)}. {o}
                                  {isRight ? ' ✓' : ''}
                                </span>
                              );
                            })}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => void handleMoveQuestion(idx, -1)}
                            aria-label="Move up"
                            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === questions.length - 1}
                            onClick={() => void handleMoveQuestion(idx, 1)}
                            aria-label="Move down"
                            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleEditQuestion(q)}
                            aria-label="Edit question"
                            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] cursor-pointer"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteQuestion(q.id)}
                            aria-label="Delete question"
                            className="p-1.5 rounded-lg text-[#64748B] hover:text-red-700 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right: Lobby Roster */}
          <aside className="lg:col-span-4 border border-[#E2E8F0] bg-white rounded-xl p-5 space-y-4 shadow-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-[#4F46E5]" />
                <h2 className="text-sm font-semibold text-[#0F172A]">Lobby</h2>
              </div>
              <span className="font-mono tabular-nums text-xs text-[#64748B]">
                {players.length}
              </span>
            </div>

            <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 text-center">
              <p className="font-mono text-3xl font-bold tracking-[0.22em] text-[#0F172A]">
                {room.code}
              </p>
            </div>

            {players.length === 0 ? (
              <p className="text-xs text-[#64748B] text-center py-6">Waiting for players...</p>
            ) : (
              <ul className="divide-y divide-[#E2E8F0] max-h-[380px] overflow-y-auto">
                {players.map((p) => (
                  <li key={p.uid} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                    <span className="text-[#0F172A] truncate">{p.displayName}</span>
                    <span className="text-xs text-emerald-700 inline-flex items-center gap-1 shrink-0 font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Ready
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        </div>
      )}

      {/* PHASE: QUESTION ACTIVE — FORMAT CUE */}
      {room.status === 'question_active' && currentQuestion && inFormatCue && (
        <div className="border border-[#E2E8F0] bg-white rounded-2xl p-12 sm:p-16 text-center space-y-6 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-[0.18em] text-[#64748B]">
            Question {room.currentQuestionIndex + 1} of {questions.length}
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
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 space-y-5">
            <div className="border border-[#E2E8F0] bg-white rounded-2xl p-6 sm:p-8 space-y-6 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="text-xs text-[#64748B]">
                  <span className="font-mono tabular-nums text-[#0F172A] font-medium">
                    Q{room.currentQuestionIndex + 1}/{questions.length}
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

              <h2 className="text-2xl sm:text-3xl font-bold text-[#0F172A] leading-snug text-balance">
                {currentQuestion.prompt}
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                {currentQuestion.options.map((opt, idx) => {
                  const isProjector = room.displayMode === 'projector';
                  const color = getOptionColor(idx);
                  return (
                    <div
                      key={idx}
                      className={
                        isProjector
                          ? `border rounded-xl p-4 flex items-center gap-3.5 ${color.softBorderClass}`
                          : 'border border-[#E2E8F0] bg-[#F8FAFC] rounded-lg p-4 flex items-center gap-3'
                      }
                    >
                      <span
                        className={
                          isProjector
                            ? `w-9 h-9 rounded-lg border font-mono text-sm font-bold flex items-center justify-center shrink-0 ${color.badgeClass}`
                            : 'w-8 h-8 rounded-md bg-white border border-[#E2E8F0] text-[#475569] font-mono text-xs font-semibold flex items-center justify-center shrink-0'
                        }
                      >
                        {String.fromCharCode(65 + idx)}
                      </span>
                      <div className="min-w-0">
                        {isProjector && (
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                            {color.name}
                          </p>
                        )}
                        <span className="text-sm sm:text-base text-[#0F172A] font-medium leading-snug">
                          {opt}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {(remainingMs <= 0 ||
                (activePlayers.length > 0 && currentRoundAnswers.length >= activePlayers.length)) && (
                <div className="border border-[#4F46E5]/30 bg-[#EEF2FF] rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs font-medium text-[#3730A3]">
                    {remainingMs <= 0 ? 'Timer finished.' : 'All active players submitted.'}
                  </span>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleReveal()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Reveal
                  </button>
                </div>
              )}
            </div>
          </div>

          <aside className="lg:col-span-4 border border-[#E2E8F0] bg-white rounded-xl p-5 space-y-4 shadow-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0F172A]">Responses</h3>
              <span className="font-mono tabular-nums text-xs text-[#475569]">
                {currentRoundAnswers.length} / {activePlayers.length}
              </span>
            </div>

            {players.length === 0 ? (
              <p className="text-xs text-[#64748B] py-4">No players joined.</p>
            ) : (
              <ul className="divide-y divide-[#E2E8F0] max-h-[420px] overflow-y-auto">
                {players.map((p) => {
                  const locked = answeredPlayerIds.has(p.uid);
                  return (
                    <li key={p.uid} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                      <div className="min-w-0">
                        <p className="text-[#0F172A] truncate">{p.displayName}</p>
                        {p.lastViolationReason && p.status !== 'active' && (
                          <p className="text-[11px] text-[#64748B] truncate">
                            {p.lastViolationReason}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-xs">
                        {p.status === 'forfeited' ? (
                          <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                            <Ban className="w-3.5 h-3.5" />
                            Forfeited
                          </span>
                        ) : p.status === 'warned' ? (
                          <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            Warned
                          </span>
                        ) : locked ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Done
                          </span>
                        ) : (
                          <span className="text-[#64748B]">—</span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>
        </div>
      )}

      {/* PHASE: QUESTION REVEAL */}
      {room.status === 'question_reveal' && currentQuestion && (
        <div className="space-y-6">
          <div className="border border-[#E2E8F0] bg-white rounded-2xl p-6 space-y-5 shadow-xs">
            <div className="text-xs text-[#64748B]">
              Q{room.currentQuestionIndex + 1}/{questions.length} ·{' '}
              <span className="font-mono tabular-nums">{currentRoundAnswers.length} submitted</span>
            </div>
            <h2 className="text-2xl font-bold text-[#0F172A] leading-snug">
              {currentQuestion.prompt}
            </h2>

            <div className="space-y-3">
              {currentQuestion.options.map((opt, idx) => {
                const isProjector = room.displayMode === 'projector';
                const color = getOptionColor(idx);
                const isCorrect = room.revealedCorrectIndices.includes(idx);
                const count = optionCounts[idx] ?? 0;
                const pct =
                  currentRoundAnswers.length > 0
                    ? Math.round((count / currentRoundAnswers.length) * 100)
                    : 0;
                return (
                  <div
                    key={idx}
                    className={`rounded-lg border p-3.5 space-y-2 ${
                      isCorrect
                        ? 'border-emerald-300 bg-emerald-50'
                        : 'border-[#E2E8F0] bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3 text-sm">
                      <span className="flex items-center gap-2.5 text-[#0F172A] font-medium min-w-0">
                        {isProjector ? (
                          <span
                            className={`w-7 h-7 rounded-md border font-mono text-xs font-bold flex items-center justify-center shrink-0 ${color.badgeClass}`}
                          >
                            {String.fromCharCode(65 + idx)}
                          </span>
                        ) : isCorrect ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                        ) : (
                          <span className="font-mono text-xs text-[#64748B] w-4 text-center">
                            {String.fromCharCode(65 + idx)}
                          </span>
                        )}
                        <span className="truncate">{opt}</span>
                        {isCorrect && isProjector && (
                          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-label="Correct" />
                        )}
                      </span>
                      <span className="font-mono tabular-nums text-xs text-[#475569] shrink-0">
                        {count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[#E2E8F0] overflow-hidden">
                      <div
                        className={`h-full ${
                          isCorrect ? 'bg-emerald-600' : isProjector ? color.barClass : 'bg-[#64748B]'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-base font-semibold text-[#0F172A]">Standings</h3>
            <LeaderboardTable
              players={players}
              showLastRound
              onForfeitPlayer={(p) => void handleManualForfeit(p)}
            />
          </div>
        </div>
      )}

      {/* PHASE: FINISHED */}
      {room.status === 'finished' && (
        <div className="space-y-8">
          <div className="text-center space-y-1">
            <p className="text-xs font-medium text-[#64748B]">Final Results</p>
            <h2 className="text-3xl font-bold text-[#0F172A]">{room.title}</h2>
          </div>

          <PodiumView players={players} />

          <div className="space-y-3">
            <h3 className="text-base font-semibold text-[#0F172A]">Full Standings</h3>
            <LeaderboardTable players={players} />
          </div>
        </div>
      )}

      {pdfModalOpen && room.status === 'lobby' && (
        <PdfQuizGeneratorModal
          mode="append-room"
          defaultTimerSec={room.defaultTimerSec}
          existingQuestionCount={questions.length}
          onClose={() => setPdfModalOpen(false)}
          onConfirm={async ({ questions: imported }) => {
            await saveQuestionsBatch(room.code, imported, questions.length);
            setPdfModalOpen(false);
          }}
        />
      )}
    </main>
  );
}
