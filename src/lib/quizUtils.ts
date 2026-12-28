import type { Player, QuestionType } from '@/src/types';

// Validation bounds mirrored verbatim from firebase-blueprint.json
export const ROOM_CODE_REGEX = /^[A-Z0-9]{6}$/;
export const VALID_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;

export const LIMITS = {
  ROOM_TITLE_MIN: 1,
  ROOM_TITLE_MAX: 80,
  HOST_NAME_MAX: 60,
  PLAYER_NAME_MAX: 40,
  PROMPT_MAX: 500,
  OPTION_MAX: 200,
  OPTIONS_MIN: 2,
  OPTIONS_MAX: 6,
  QUESTIONS_MAX: 100,
  TIMER_MIN: 5,
  TIMER_MAX: 120,
  TIMER_DEFAULT: 15,
  VIOLATION_REASON_MAX: 120,
} as const;

export const BASE_POINTS = 500;
export const MAX_SPEED_BONUS = 500;
export const FORMAT_CUE_MS = 2500;

export interface OptionColorStyle {
  name: string;
  tileClass: string;
  selectedRingClass: string;
  badgeClass: string;
  softBorderClass: string;
  barClass: string;
}

export const OPTION_COLORS: readonly OptionColorStyle[] = [
  {
    name: 'Red',
    tileClass: 'bg-[#DC2626] hover:bg-[#B91C1C] text-white border-[#B91C1C]',
    selectedRingClass: 'ring-4 ring-[#FCA5A5] border-[#7F1D1D]',
    badgeClass: 'bg-[#DC2626] text-white border-[#B91C1C]',
    softBorderClass: 'border-[#FCA5A5] bg-[#FEF2F2]',
    barClass: 'bg-[#DC2626]',
  },
  {
    name: 'Blue',
    tileClass: 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white border-[#1D4ED8]',
    selectedRingClass: 'ring-4 ring-[#93C5FD] border-[#1E3A8A]',
    badgeClass: 'bg-[#2563EB] text-white border-[#1D4ED8]',
    softBorderClass: 'border-[#93C5FD] bg-[#EFF6FF]',
    barClass: 'bg-[#2563EB]',
  },
  {
    name: 'Green',
    tileClass: 'bg-[#15803D] hover:bg-[#166534] text-white border-[#166534]',
    selectedRingClass: 'ring-4 ring-[#86EFAC] border-[#14532D]',
    badgeClass: 'bg-[#15803D] text-white border-[#166534]',
    softBorderClass: 'border-[#86EFAC] bg-[#F0FDF4]',
    barClass: 'bg-[#15803D]',
  },
  {
    name: 'Yellow',
    tileClass: 'bg-[#FACC15] hover:bg-[#EAB308] text-[#0F172A] border-[#CA8A04]',
    selectedRingClass: 'ring-4 ring-[#FDE047] border-[#854D0E]',
    badgeClass: 'bg-[#FACC15] text-[#0F172A] border-[#CA8A04]',
    softBorderClass: 'border-[#FDE047] bg-[#FEFCE8]',
    barClass: 'bg-[#EAB308]',
  },
  {
    name: 'Purple',
    tileClass: 'bg-[#7C3AED] hover:bg-[#6D28D9] text-white border-[#6D28D9]',
    selectedRingClass: 'ring-4 ring-[#C4B5FD] border-[#4C1D95]',
    badgeClass: 'bg-[#7C3AED] text-white border-[#6D28D9]',
    softBorderClass: 'border-[#C4B5FD] bg-[#F5F3FF]',
    barClass: 'bg-[#7C3AED]',
  },
  {
    name: 'Teal',
    tileClass: 'bg-[#0F766E] hover:bg-[#115E59] text-white border-[#115E59]',
    selectedRingClass: 'ring-4 ring-[#5EEAD4] border-[#134E4A]',
    badgeClass: 'bg-[#0F766E] text-white border-[#115E59]',
    softBorderClass: 'border-[#5EEAD4] bg-[#F0FDFA]',
    barClass: 'bg-[#0F766E]',
  },
] as const;

export function getOptionColor(idx: number): OptionColorStyle {
  return OPTION_COLORS[idx % OPTION_COLORS.length];
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRoomCode(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 6; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

export function normalizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

export function clamp(val: number, min: number, max: number): number {
  return Math.min(Math.max(val, min), max);
}

export function isAnswerCorrect(selectedIndices: number[], correctIndices: number[]): boolean {
  if (selectedIndices.length !== correctIndices.length) return false;
  const selectedSet = new Set(selectedIndices);
  if (selectedSet.size !== correctIndices.length) return false;
  return correctIndices.every((idx) => selectedSet.has(idx));
}

export function calculateSpeedPoints(
  correct: boolean,
  elapsedMs: number,
  durationSec: number,
): number {
  if (!correct) return 0;
  const durationMs = Math.max(durationSec * 1000, 1000);
  const ratio = clamp(1 - elapsedMs / durationMs, 0, 1);
  return Math.round(BASE_POINTS + MAX_SPEED_BONUS * ratio);
}

export function getQuestionTypeLabel(type: QuestionType): string {
  switch (type) {
    case 'true_false':
      return 'True / False';
    case 'mcq':
      return 'MCQ';
    case 'multiple':
      return 'Select All That Apply';
  }
}

export function sortLeaderboard(players: Player[]): Player[] {
  return [...players].sort((a, b) => {
    // Active/warned players rank ahead of forfeited players at equal or lower score
    const aForfeit = a.status === 'forfeited' ? 1 : 0;
    const bForfeit = b.status === 'forfeited' ? 1 : 0;
    if (aForfeit !== bForfeit) return aForfeit - bForfeit;
    if (b.score !== a.score) return b.score - a.score;
    if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
    const aAvg = a.correctCount > 0 ? a.totalResponseMs / a.correctCount : Number.MAX_SAFE_INTEGER;
    const bAvg = b.correctCount > 0 ? b.totalResponseMs / b.correctCount : Number.MAX_SAFE_INTEGER;
    if (aAvg !== bAvg) return aAvg - bAvg;
    return a.displayName.localeCompare(b.displayName);
  });
}

export function formatAvgResponse(player: Player): string {
  if (player.correctCount <= 0) return '—';
  const seconds = player.totalResponseMs / player.correctCount / 1000;
  return `${seconds.toFixed(2)}s`;
}

export function formatSeconds(ms: number): string {
  const clamped = Math.max(0, ms);
  return `${(clamped / 1000).toFixed(1)}s`;
}

export function exportLeaderboardCsv(roomTitle: string, roomCode: string, players: Player[]): void {
  const sorted = sortLeaderboard(players);
  const header = [
    'Rank',
    'Display Name',
    'Score',
    'Correct Answers',
    'Questions Answered',
    'Avg Response (s)',
    'Violations',
    'Integrity Status',
  ];

  const rows = sorted.map((p, idx) => {
    const avgSec = p.correctCount > 0 ? (p.totalResponseMs / p.correctCount / 1000).toFixed(2) : '';
    const safeName = `"${p.displayName.replace(/"/g, '""')}"`;
    return [
      String(idx + 1),
      safeName,
      String(p.score),
      String(p.correctCount),
      String(p.answeredCount),
      avgSec,
      String(p.violations),
      p.status,
    ].join(',');
  });

  const csv = [header.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeSlug = roomTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'quizzer';
  link.href = url;
  link.download = `${safeSlug}-${roomCode}-results.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
