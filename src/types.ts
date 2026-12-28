import { Timestamp } from 'firebase/firestore';

export type RoomStatus = 'lobby' | 'question_active' | 'question_reveal' | 'finished';
export type QuestionType = 'true_false' | 'mcq' | 'multiple';
export type PlayerStatus = 'active' | 'warned' | 'forfeited';
export type RoomDisplayMode = 'both' | 'projector';

export interface UserProfile {
  displayName: string;
  email?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Room {
  code: string;
  title: string;
  hostId: string;
  hostName: string;
  defaultTimerSec: number;
  displayMode?: RoomDisplayMode;
  status: RoomStatus;
  questionCount: number;
  currentQuestionIndex: number;
  currentQuestionId: string;
  currentQuestionTimerSec: number;
  questionStartedAt?: Timestamp;
  revealedCorrectIndices: number[];
  revealedQuestionId: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Question {
  id: string;
  orderIndex: number;
  type: QuestionType;
  prompt: string;
  options: string[];
  timeLimitSec: number;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface QuestionKey {
  id: string;
  correctIndices: number[];
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface QuestionDraft {
  id?: string;
  type: QuestionType;
  prompt: string;
  options: string[];
  correctIndices: number[];
  timeLimitSec: number;
}

export interface Player {
  uid: string;
  displayName: string;
  score: number;
  correctCount: number;
  totalResponseMs: number;
  answeredCount: number;
  status: PlayerStatus;
  violations: number;
  lastViolationReason: string;
  lastViolationAt?: Timestamp;
  lastQuestionPoints: number;
  lastQuestionCorrect: boolean;
  joinedAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Answer {
  id: string;
  questionIndex: number;
  questionId: string;
  playerId: string;
  selectedIndices: number[];
  submittedAt?: Timestamp;
}

export type AppView =
  | { name: 'landing' }
  | { name: 'host-dashboard' }
  | { name: 'host-room'; roomCode: string }
  | { name: 'player-room'; roomCode: string };
