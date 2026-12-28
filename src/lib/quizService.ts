import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '@/src/lib/firebase';
import {
  calculateSpeedPoints,
  clamp,
  FORMAT_CUE_MS,
  generateRoomCode,
  isAnswerCorrect,
  LIMITS,
  normalizeRoomCode,
  ROOM_CODE_REGEX,
} from '@/src/lib/quizUtils';
import type {
  Answer,
  Player,
  Question,
  QuestionDraft,
  QuestionKey,
  Room,
  RoomDisplayMode,
} from '@/src/types';

function makeQuestionId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `q_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  return `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const PROFILE_SYNC_KEY_PREFIX = 'quizzer:profile-sync:';
const HOST_ROOMS_CACHE_KEY_PREFIX = 'quizzer:host-rooms:';

function readCachedProfileSig(uid: string): string | null {
  try {
    return window.sessionStorage.getItem(`${PROFILE_SYNC_KEY_PREFIX}${uid}`);
  } catch {
    return null;
  }
}

function writeCachedProfileSig(uid: string, sig: string): void {
  try {
    window.sessionStorage.setItem(`${PROFILE_SYNC_KEY_PREFIX}${uid}`, sig);
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

interface CachedRoomSummary {
  code: string;
  title: string;
  hostId: string;
  hostName: string;
  defaultTimerSec: number;
  displayMode?: RoomDisplayMode;
  status: Room['status'];
  questionCount: number;
  currentQuestionIndex: number;
  currentQuestionId: string;
  currentQuestionTimerSec: number;
  revealedCorrectIndices: number[];
  revealedQuestionId: string;
}

export function readCachedHostRooms(hostId: string): Room[] {
  try {
    const raw = window.localStorage.getItem(`${HOST_ROOMS_CACHE_KEY_PREFIX}${hostId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as CachedRoomSummary[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((r) => r && typeof r.code === 'string' && typeof r.title === 'string')
      .map((r) => ({
        code: r.code,
        title: r.title,
        hostId: r.hostId || hostId,
        hostName: r.hostName || 'Host',
        defaultTimerSec: typeof r.defaultTimerSec === 'number' ? r.defaultTimerSec : LIMITS.TIMER_DEFAULT,
        displayMode: r.displayMode === 'projector' ? 'projector' : 'both',
        status: r.status || 'lobby',
        questionCount: typeof r.questionCount === 'number' ? r.questionCount : 0,
        currentQuestionIndex: typeof r.currentQuestionIndex === 'number' ? r.currentQuestionIndex : -1,
        currentQuestionId: r.currentQuestionId || '',
        currentQuestionTimerSec:
          typeof r.currentQuestionTimerSec === 'number' ? r.currentQuestionTimerSec : LIMITS.TIMER_DEFAULT,
        revealedCorrectIndices: Array.isArray(r.revealedCorrectIndices) ? r.revealedCorrectIndices : [],
        revealedQuestionId: r.revealedQuestionId || '',
      }));
  } catch {
    return [];
  }
}

export function writeCachedHostRooms(hostId: string, rooms: Room[]): void {
  try {
    const summaries: CachedRoomSummary[] = rooms.slice(0, 50).map((r) => ({
      code: r.code,
      title: r.title,
      hostId: r.hostId,
      hostName: r.hostName,
      defaultTimerSec: r.defaultTimerSec,
      displayMode: r.displayMode ?? 'both',
      status: r.status,
      questionCount: r.questionCount,
      currentQuestionIndex: r.currentQuestionIndex,
      currentQuestionId: r.currentQuestionId,
      currentQuestionTimerSec: r.currentQuestionTimerSec,
      revealedCorrectIndices: r.revealedCorrectIndices ?? [],
      revealedQuestionId: r.revealedQuestionId ?? '',
    }));
    window.localStorage.setItem(`${HOST_ROOMS_CACHE_KEY_PREFIX}${hostId}`, JSON.stringify(summaries));
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export async function upsertUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const displayName = (user.displayName || user.email?.split('@')[0] || 'Quiz User')
    .trim()
    .slice(0, LIMITS.HOST_NAME_MAX);
  const email = user.email ? user.email.trim().slice(0, 120) : undefined;
  const sig = JSON.stringify({ displayName, email: email ?? '' });

  // Skip Firestore read/write on repeated loads in the same session when unchanged.
  if (readCachedProfileSig(user.uid) === sig) {
    return;
  }

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (email) payload.email = email;
      await setDoc(ref, payload);
    } else {
      const existing = snap.data() as { displayName?: string; email?: string };
      const unchanged =
        existing.displayName === displayName && (existing.email ?? '') === (email ?? '');
      if (!unchanged) {
        const payload: Record<string, unknown> = {
          displayName,
          updatedAt: serverTimestamp(),
        };
        if (email) payload.email = email;
        await updateDoc(ref, payload);
      }
    }
    writeCachedProfileSig(user.uid, sig);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchHostRooms(hostId: string): Promise<Room[]> {
  const path = 'rooms';
  try {
    const q = query(
      collection(db, 'rooms'),
      where('hostId', '==', hostId),
      limit(50),
    );
    const snap = await getDocs(q);
    const rooms = snap.docs.map((d) => d.data() as Room);
    rooms.sort((a, b) => {
      const aMs = a.createdAt?.toMillis() ?? 0;
      const bMs = b.createdAt?.toMillis() ?? 0;
      return bMs - aMs;
    });
    return rooms;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchRoomQuestions(roomCode: string): Promise<Question[]> {
  const path = `rooms/${roomCode}/questions`;
  try {
    const snap = await getDocs(
      query(collection(db, 'rooms', roomCode, 'questions'), orderBy('orderIndex', 'asc'), limit(100)),
    );
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<Question, 'id'>),
    }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchRoomQuestionsAndKeys(
  roomCode: string,
): Promise<{ questions: Question[]; keysMap: Record<string, QuestionKey> }> {
  const questions = await fetchRoomQuestions(roomCode);
  const path = `rooms/${roomCode}/questionKeys`;
  try {
    const kSnap = await getDocs(
      query(collection(db, 'rooms', roomCode, 'questionKeys'), limit(100)),
    );
    const keysMap: Record<string, QuestionKey> = {};
    kSnap.docs.forEach((d) => {
      keysMap[d.id] = {
        id: d.id,
        ...(d.data() as Omit<QuestionKey, 'id'>),
      };
    });
    return { questions, keysMap };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createRoom(params: {
  hostId: string;
  hostName: string;
  title: string;
  defaultTimerSec: number;
  displayMode?: RoomDisplayMode;
}): Promise<Room> {
  const cleanTitle = params.title.trim().slice(0, LIMITS.ROOM_TITLE_MAX);
  if (!cleanTitle) {
    throw new Error('Please enter a quiz title.');
  }
  const timerSec = clamp(Math.round(params.defaultTimerSec), LIMITS.TIMER_MIN, LIMITS.TIMER_MAX);
  const cleanHostName = (params.hostName.trim() || 'Host').slice(0, LIMITS.HOST_NAME_MAX);

  let code = '';
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = generateRoomCode();
    try {
      const existing = await getDoc(doc(db, 'rooms', candidate));
      if (!existing.exists()) {
        code = candidate;
        break;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `rooms/${candidate}`);
    }
  }

  if (!code) {
    throw new Error('Could not generate a unique room code. Please try again.');
  }

  const roomData = {
    code,
    title: cleanTitle,
    hostId: params.hostId,
    hostName: cleanHostName,
    defaultTimerSec: timerSec,
    displayMode: (params.displayMode ?? 'both') as RoomDisplayMode,
    status: 'lobby' as const,
    questionCount: 0,
    currentQuestionIndex: -1,
    currentQuestionId: '',
    currentQuestionTimerSec: timerSec,
    revealedCorrectIndices: [] as number[],
    revealedQuestionId: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'rooms', code), roomData);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `rooms/${code}`);
  }

  return {
    ...roomData,
    createdAt: undefined,
    updatedAt: undefined,
  };
}

export async function duplicateRoom(
  sourceRoom: Room,
  hostId: string,
  hostName: string,
): Promise<Room> {
  const baseTitle = `${sourceRoom.title} (Copy)`.slice(0, LIMITS.ROOM_TITLE_MAX);
  const newRoom = await createRoom({
    hostId,
    hostName,
    title: baseTitle,
    defaultTimerSec: sourceRoom.defaultTimerSec,
    displayMode: sourceRoom.displayMode ?? 'both',
  });

  try {
    const qSnap = await getDocs(
      query(collection(db, 'rooms', sourceRoom.code, 'questions'), orderBy('orderIndex', 'asc'), limit(100)),
    );
    const kSnap = await getDocs(
      query(collection(db, 'rooms', sourceRoom.code, 'questionKeys'), limit(100)),
    );

    const keyMap = new Map<string, number[]>();
    kSnap.docs.forEach((d) => {
      const data = d.data() as { correctIndices?: number[] };
      if (Array.isArray(data.correctIndices)) {
        keyMap.set(d.id, data.correctIndices);
      }
    });

    if (!qSnap.empty) {
      const batch = writeBatch(db);
      qSnap.docs.forEach((d, idx) => {
        const qData = d.data() as Omit<Question, 'id'>;
        const newQId = makeQuestionId();
        const correct = keyMap.get(d.id) ?? [0];

        batch.set(doc(db, 'rooms', newRoom.code, 'questions', newQId), {
          orderIndex: idx,
          type: qData.type,
          prompt: qData.prompt.slice(0, LIMITS.PROMPT_MAX),
          options: qData.options.map((o) => o.slice(0, LIMITS.OPTION_MAX)),
          timeLimitSec: clamp(qData.timeLimitSec, LIMITS.TIMER_MIN, LIMITS.TIMER_MAX),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        batch.set(doc(db, 'rooms', newRoom.code, 'questionKeys', newQId), {
          correctIndices: correct,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      batch.update(doc(db, 'rooms', newRoom.code), {
        questionCount: qSnap.size,
        updatedAt: serverTimestamp(),
      });

      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `rooms/${newRoom.code}/questions`);
  }

  return newRoom;
}

export async function updateRoomSettings(
  roomCode: string,
  params: { title: string; defaultTimerSec: number; displayMode?: RoomDisplayMode },
): Promise<void> {
  const cleanTitle = params.title.trim().slice(0, LIMITS.ROOM_TITLE_MAX);
  if (!cleanTitle) {
    throw new Error('Room title cannot be empty.');
  }
  const timerSec = clamp(Math.round(params.defaultTimerSec), LIMITS.TIMER_MIN, LIMITS.TIMER_MAX);
  const payload: Record<string, unknown> = {
    title: cleanTitle,
    defaultTimerSec: timerSec,
    currentQuestionTimerSec: timerSec,
    updatedAt: serverTimestamp(),
  };
  if (params.displayMode) {
    payload.displayMode = params.displayMode;
  }
  try {
    await updateDoc(doc(db, 'rooms', roomCode), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }
}

export async function deleteRoom(roomCode: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'rooms', roomCode));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `rooms/${roomCode}`);
  }
}

export async function saveQuestion(
  roomCode: string,
  draft: QuestionDraft,
  currentCount: number,
  existingOrderIndex?: number,
): Promise<string> {
  const prompt = draft.prompt.trim().slice(0, LIMITS.PROMPT_MAX);
  if (!prompt) throw new Error('Question prompt is required.');

  const options = draft.options.map((o) => o.trim().slice(0, LIMITS.OPTION_MAX));
  if (options.length < LIMITS.OPTIONS_MIN || options.length > LIMITS.OPTIONS_MAX) {
    throw new Error('Provide between 2 and 6 answer options.');
  }
  if (options.some((o) => o.length === 0)) {
    throw new Error('All answer options must contain text.');
  }

  const validCorrect = Array.from(
    new Set(draft.correctIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < options.length)),
  ).sort((a, b) => a - b);

  if (draft.type === 'multiple' && validCorrect.length < 2) {
    throw new Error('Select at least 2 correct answers for multiple-correct questions.');
  }
  if ((draft.type === 'mcq' || draft.type === 'true_false') && validCorrect.length !== 1) {
    throw new Error('Select exactly 1 correct answer.');
  }

  const timeLimitSec = clamp(Math.round(draft.timeLimitSec), LIMITS.TIMER_MIN, LIMITS.TIMER_MAX);
  const isEdit = Boolean(draft.id);
  const qId = draft.id || makeQuestionId();
  const orderIndex = isEdit ? (existingOrderIndex ?? 0) : Math.min(currentCount, 99);

  if (!isEdit && currentCount >= LIMITS.QUESTIONS_MAX) {
    throw new Error(`Maximum of ${LIMITS.QUESTIONS_MAX} questions per room reached.`);
  }

  const batch = writeBatch(db);
  const qRef = doc(db, 'rooms', roomCode, 'questions', qId);
  const kRef = doc(db, 'rooms', roomCode, 'questionKeys', qId);

  if (isEdit) {
    batch.update(qRef, {
      orderIndex,
      type: draft.type,
      prompt,
      options,
      timeLimitSec,
      updatedAt: serverTimestamp(),
    });
    batch.update(kRef, {
      correctIndices: validCorrect,
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.set(qRef, {
      orderIndex,
      type: draft.type,
      prompt,
      options,
      timeLimitSec,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(kRef, {
      correctIndices: validCorrect,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'rooms', roomCode), {
      questionCount: currentCount + 1,
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
    return qId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `rooms/${roomCode}/questions/${qId}`);
  }
}

export async function saveQuestionsBatch(
  roomCode: string,
  drafts: QuestionDraft[],
  currentCount: number,
): Promise<number> {
  if (drafts.length === 0) return 0;
  if (currentCount + drafts.length > LIMITS.QUESTIONS_MAX) {
    throw new Error(
      `Cannot add ${drafts.length} questions (room limit is ${LIMITS.QUESTIONS_MAX}, currently ${currentCount}).`,
    );
  }

  const batch = writeBatch(db);
  let added = 0;

  for (const draft of drafts) {
    const prompt = draft.prompt.trim().slice(0, LIMITS.PROMPT_MAX);
    const options = draft.options
      .map((o) => o.trim().slice(0, LIMITS.OPTION_MAX))
      .filter((o) => o.length > 0)
      .slice(0, LIMITS.OPTIONS_MAX);
    if (!prompt || options.length < LIMITS.OPTIONS_MIN) continue;

    const validCorrect = Array.from(
      new Set(draft.correctIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < options.length)),
    ).sort((a, b) => a - b);

    if (draft.type === 'multiple' && validCorrect.length < 2) continue;
    if ((draft.type === 'mcq' || draft.type === 'true_false') && validCorrect.length !== 1) continue;

    const timeLimitSec = clamp(Math.round(draft.timeLimitSec), LIMITS.TIMER_MIN, LIMITS.TIMER_MAX);
    const qId = makeQuestionId();
    const orderIndex = Math.min(currentCount + added, 99);

    batch.set(doc(db, 'rooms', roomCode, 'questions', qId), {
      orderIndex,
      type: draft.type,
      prompt,
      options,
      timeLimitSec,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'rooms', roomCode, 'questionKeys', qId), {
      correctIndices: validCorrect,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    added += 1;
  }

  if (added === 0) {
    throw new Error('No valid questions remained to import.');
  }

  batch.update(doc(db, 'rooms', roomCode), {
    questionCount: currentCount + added,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return added;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `rooms/${roomCode}/questions`);
  }
}

export async function deleteQuestion(
  roomCode: string,
  questionId: string,
  remainingQuestions: Question[],
): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'rooms', roomCode, 'questions', questionId));
  batch.delete(doc(db, 'rooms', roomCode, 'questionKeys', questionId));

  remainingQuestions.forEach((q, idx) => {
    if (q.orderIndex !== idx) {
      batch.update(doc(db, 'rooms', roomCode, 'questions', q.id), {
        orderIndex: idx,
        updatedAt: serverTimestamp(),
      });
    }
  });

  batch.update(doc(db, 'rooms', roomCode), {
    questionCount: remainingQuestions.length,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `rooms/${roomCode}/questions/${questionId}`);
  }
}

export async function reorderQuestions(
  roomCode: string,
  orderedQuestions: Question[],
): Promise<void> {
  const batch = writeBatch(db);
  orderedQuestions.forEach((q, idx) => {
    if (q.orderIndex !== idx) {
      batch.update(doc(db, 'rooms', roomCode, 'questions', q.id), {
        orderIndex: idx,
        updatedAt: serverTimestamp(),
      });
    }
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}/questions`);
  }
}

export async function joinRoom(
  rawCode: string,
  uid: string,
  rawDisplayName: string,
): Promise<{ room: Room; role: 'host' | 'player' }> {
  const code = normalizeRoomCode(rawCode);
  if (!ROOM_CODE_REGEX.test(code)) {
    throw new Error('Enter a valid 6-character room code.');
  }

  const displayName = rawDisplayName.trim().slice(0, LIMITS.PLAYER_NAME_MAX);
  if (!displayName) {
    throw new Error('Please enter your display name.');
  }

  let roomSnap;
  try {
    roomSnap = await getDoc(doc(db, 'rooms', code));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `rooms/${code}`);
  }

  if (!roomSnap.exists()) {
    throw new Error(`No room found with code "${code}". Double-check with your host.`);
  }

  const room = roomSnap.data() as Room;
  if (room.hostId === uid) {
    return { room, role: 'host' };
  }

  const playerRef = doc(db, 'rooms', code, 'players', uid);
  let playerSnap;
  try {
    playerSnap = await getDoc(playerRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `rooms/${code}/players/${uid}`);
  }

  if (playerSnap.exists()) {
    const existingPlayer = playerSnap.data() as Player;
    if (
      room.status === 'lobby' &&
      existingPlayer.status !== 'forfeited' &&
      existingPlayer.displayName !== displayName
    ) {
      try {
        await updateDoc(playerRef, {
          displayName,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `rooms/${code}/players/${uid}`);
      }
    }
    return { room, role: 'player' };
  }

  if (room.status === 'finished') {
    throw new Error('This quiz session has already finished.');
  }

  try {
    await setDoc(playerRef, {
      uid,
      displayName,
      score: 0,
      correctCount: 0,
      totalResponseMs: 0,
      answeredCount: 0,
      status: 'active',
      violations: 0,
      lastViolationReason: '',
      lastQuestionPoints: 0,
      lastQuestionCorrect: false,
      joinedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `rooms/${code}/players/${uid}`);
  }

  return { room, role: 'player' };
}

export async function updatePlayerDisplayName(
  roomCode: string,
  uid: string,
  rawName: string,
): Promise<void> {
  const displayName = rawName.trim().slice(0, LIMITS.PLAYER_NAME_MAX);
  if (!displayName) throw new Error('Display name cannot be empty.');
  try {
    await updateDoc(doc(db, 'rooms', roomCode, 'players', uid), {
      displayName,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}/players/${uid}`);
  }
}

export async function launchQuestion(
  roomCode: string,
  question: Question,
  questionIndex: number,
  defaultTimerSec: number,
): Promise<void> {
  const timerSec = clamp(question.timeLimitSec || defaultTimerSec, LIMITS.TIMER_MIN, LIMITS.TIMER_MAX);
  try {
    await updateDoc(doc(db, 'rooms', roomCode), {
      status: 'question_active',
      currentQuestionIndex: questionIndex,
      currentQuestionId: question.id,
      currentQuestionTimerSec: timerSec,
      questionStartedAt: serverTimestamp(),
      revealedCorrectIndices: [],
      revealedQuestionId: '',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }
}

export async function revealQuestion(
  roomCode: string,
  room: Room,
  question: Question,
  answerKey: QuestionKey | undefined,
  players: Player[],
  answers: Answer[],
): Promise<void> {
  const correctIndices = answerKey?.correctIndices ?? [];
  const startedMs = room.questionStartedAt?.toMillis() ?? Date.now();
  const durationSec = room.currentQuestionTimerSec || question.timeLimitSec || LIMITS.TIMER_DEFAULT;

  const answerByPlayer = new Map<string, Answer>();
  answers.forEach((a) => {
    if (a.questionId === question.id && a.questionIndex === room.currentQuestionIndex) {
      answerByPlayer.set(a.playerId, a);
    }
  });

  const batch = writeBatch(db);

  batch.update(doc(db, 'rooms', roomCode), {
    status: 'question_reveal',
    revealedCorrectIndices: correctIndices,
    revealedQuestionId: question.id,
    updatedAt: serverTimestamp(),
  });

  players.forEach((player) => {
    // Forfeited players remain locked at 0 points for all subsequent questions.
    if (player.status === 'forfeited') return;

    const submission = answerByPlayer.get(player.uid);
    let earnedPoints = 0;
    let isCorrect = false;
    let addedMs = 0;
    let addedAnswered = 0;

    if (submission) {
      addedAnswered = 1;
      isCorrect = isAnswerCorrect(submission.selectedIndices, correctIndices);
      const submittedMs = submission.submittedAt?.toMillis() ?? Date.now();
      const elapsedMs = clamp(submittedMs - (startedMs + FORMAT_CUE_MS), 0, durationSec * 1000);
      earnedPoints = calculateSpeedPoints(isCorrect, elapsedMs, durationSec);
      if (isCorrect) {
        addedMs = Math.round(elapsedMs);
      }
    }

    batch.update(doc(db, 'rooms', roomCode, 'players', player.uid), {
      score: Math.min(player.score + earnedPoints, 1000000),
      correctCount: Math.min(player.correctCount + (isCorrect ? 1 : 0), 100),
      totalResponseMs: Math.min(player.totalResponseMs + addedMs, 12000000),
      answeredCount: Math.min(player.answeredCount + addedAnswered, 100),
      lastQuestionPoints: earnedPoints,
      lastQuestionCorrect: isCorrect,
      updatedAt: serverTimestamp(),
    });
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `rooms/${roomCode}`);
  }
}

export async function finishQuiz(roomCode: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'rooms', roomCode), {
      status: 'finished',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }
}

export async function submitAnswer(
  roomCode: string,
  questionIndex: number,
  questionId: string,
  playerId: string,
  selectedIndices: number[],
): Promise<void> {
  const uniqueSorted = Array.from(new Set(selectedIndices)).sort((a, b) => a - b);
  if (uniqueSorted.length === 0) {
    throw new Error('Select at least one answer option.');
  }

  const answerId = `${questionIndex}_${playerId}`;
  try {
    await setDoc(doc(db, 'rooms', roomCode, 'answers', answerId), {
      questionIndex,
      questionId,
      playerId,
      selectedIndices: uniqueSorted,
      submittedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `rooms/${roomCode}/answers/${answerId}`);
  }
}

export async function recordCheatViolation(
  roomCode: string,
  player: Player,
  rawReason: string,
): Promise<'warned' | 'forfeited' | 'unchanged'> {
  if (player.status === 'forfeited' || player.violations >= 2) {
    return 'unchanged';
  }

  const reason = rawReason.trim().slice(0, LIMITS.VIOLATION_REASON_MAX) || 'Focus loss detected';
  const nextStatus = player.violations === 0 ? 'warned' : 'forfeited';
  const nextViolations = player.violations === 0 ? 1 : 2;

  try {
    await updateDoc(doc(db, 'rooms', roomCode, 'players', player.uid), {
      status: nextStatus,
      violations: nextViolations,
      lastViolationReason: reason,
      lastViolationAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return nextStatus;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}/players/${player.uid}`);
  }
}

export async function hostForfeitPlayer(
  roomCode: string,
  playerId: string,
  rawReason: string,
): Promise<void> {
  const reason = rawReason.trim().slice(0, LIMITS.VIOLATION_REASON_MAX) || 'Forfeited by host';
  try {
    await updateDoc(doc(db, 'rooms', roomCode, 'players', playerId), {
      status: 'forfeited',
      violations: 2,
      lastViolationReason: reason,
      lastViolationAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}/players/${playerId}`);
  }
}
