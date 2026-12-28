import { Award, Trophy } from 'lucide-react';
import { formatAvgResponse, sortLeaderboard } from '@/src/lib/quizUtils';
import type { Player } from '@/src/types';

interface PodiumViewProps {
  players: Player[];
}

export function PodiumView({ players }: PodiumViewProps) {
  const ranked = sortLeaderboard(players).filter((p) => p.status !== 'forfeited');
  const first = ranked[0];
  const second = ranked[1];
  const third = ranked[2];

  if (!first) return null;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
      {/* 2nd Place */}
      <div className="order-2 sm:order-1 border border-[#E2E8F0] bg-white rounded-xl p-5 text-center space-y-2 shadow-xs">
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#475569]">
          <Award className="w-4 h-4 text-[#64748B]" aria-hidden="true" />
          2nd Place
        </div>
        <p className="text-lg font-semibold text-[#0F172A] truncate">
          {second ? second.displayName : '—'}
        </p>
        <p className="font-mono tabular-nums text-xl font-bold text-[#0F172A]">
          {second ? second.score.toLocaleString() : '0'}
        </p>
        <p className="text-xs text-[#64748B] font-mono tabular-nums">
          {second ? `${second.correctCount} correct · ${formatAvgResponse(second)}` : '—'}
        </p>
      </div>

      {/* 1st Place */}
      <div className="order-1 sm:order-2 border border-[#4F46E5]/35 bg-[#EEF2FF] rounded-xl p-6 text-center space-y-2.5 sm:pb-8 shadow-xs">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
          <Trophy className="w-4 h-4" aria-hidden="true" />
          1st Place
        </div>
        <p className="text-xl font-bold text-[#0F172A] truncate">{first.displayName}</p>
        <p className="font-mono tabular-nums text-3xl font-bold text-[#0F172A]">
          {first.score.toLocaleString()}
        </p>
        <p className="text-xs text-[#475569] font-mono tabular-nums">
          {first.correctCount} correct · {formatAvgResponse(first)}
        </p>
      </div>

      {/* 3rd Place */}
      <div className="order-3 border border-[#E2E8F0] bg-white rounded-xl p-5 text-center space-y-2 shadow-xs">
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#475569]">
          <Award className="w-4 h-4 text-amber-700" />
          3rd Place
        </div>
        <p className="text-lg font-semibold text-[#0F172A] truncate">
          {third ? third.displayName : '—'}
        </p>
        <p className="font-mono tabular-nums text-xl font-bold text-[#0F172A]">
          {third ? third.score.toLocaleString() : '0'}
        </p>
        <p className="text-xs text-[#64748B] font-mono tabular-nums">
          {third ? `${third.correctCount} correct · ${formatAvgResponse(third)}` : '—'}
        </p>
      </div>
    </div>
  );
}
