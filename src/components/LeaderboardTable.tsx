import { AlertTriangle, Ban, CheckCircle2, Trophy } from 'lucide-react';
import { formatAvgResponse, sortLeaderboard } from '@/src/lib/quizUtils';
import type { Player } from '@/src/types';

interface LeaderboardTableProps {
  players: Player[];
  highlightUid?: string;
  showLastRound?: boolean;
  emptyMessage?: string;
  onForfeitPlayer?: (player: Player) => void;
}

export function LeaderboardTable({
  players,
  highlightUid,
  showLastRound = false,
  emptyMessage = 'No contestants have joined yet.',
  onForfeitPlayer,
}: LeaderboardTableProps) {
  const sorted = sortLeaderboard(players);

  if (sorted.length === 0) {
    return (
      <div className="border border-[#E2E8F0] bg-white rounded-xl px-6 py-10 text-center">
        <p className="text-sm text-[#64748B]">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <div className="border border-[#E2E8F0] bg-white rounded-xl overflow-hidden shadow-xs">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#64748B]">
              <th className="py-3 pl-5 pr-3 w-14">Rank</th>
              <th className="py-3 px-3">Contestant</th>
              <th className="py-3 px-3">Integrity</th>
              <th className="py-3 px-3 text-right">Correct</th>
              <th className="py-3 px-3 text-right">Avg Speed</th>
              {showLastRound && <th className="py-3 px-3 text-right">Last Round</th>}
              <th className="py-3 pl-3 pr-5 text-right">Score</th>
              {onForfeitPlayer && <th className="py-3 pr-5 text-right w-24">Action</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E2E8F0] text-sm">
            {sorted.map((player, idx) => {
              const isMe = highlightUid === player.uid;
              const isTop = idx === 0 && player.status !== 'forfeited' && player.score > 0;
              return (
                <tr
                  key={player.uid}
                  className={`transition-colors ${
                    isMe ? 'bg-[#EEF2FF]' : 'hover:bg-[#F8FAFC]'
                  }`}
                >
                  <td className="py-3 pl-5 pr-3 font-mono tabular-nums text-xs text-[#64748B]">
                    <span className="inline-flex items-center gap-1.5">
                      {isTop && <Trophy className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
                      {idx + 1}
                    </span>
                  </td>
                  <td className="py-3 px-3">
                    <div className="font-medium text-[#0F172A] truncate max-w-[200px]">
                      {player.displayName}
                      {isMe && (
                        <span className="ml-2 text-xs font-normal text-[#64748B]">(You)</span>
                      )}
                    </div>
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    {player.status === 'forfeited' ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700">
                        <Ban className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        Forfeited
                      </span>
                    ) : player.status === 'warned' ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        Warning 1/2
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        Clean
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums text-xs text-[#334155]">
                    {player.correctCount}
                    <span className="text-[#64748B]">/{player.answeredCount}</span>
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums text-xs text-[#334155]">
                    {formatAvgResponse(player)}
                  </td>
                  {showLastRound && (
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-xs">
                      {player.status === 'forfeited' ? (
                        <span className="text-[#64748B]">—</span>
                      ) : player.lastQuestionCorrect ? (
                        <span className="text-emerald-700 font-medium">
                          +{player.lastQuestionPoints}
                        </span>
                      ) : (
                        <span className="text-[#64748B]">+0</span>
                      )}
                    </td>
                  )}
                  <td className="py-3 pl-3 pr-5 text-right font-mono tabular-nums font-semibold text-[#0F172A]">
                    {player.score.toLocaleString()}
                  </td>
                  {onForfeitPlayer && (
                    <td className="py-3 pr-5 text-right whitespace-nowrap">
                      {player.status !== 'forfeited' ? (
                        <button
                          type="button"
                          onClick={() => onForfeitPlayer(player)}
                          className="text-xs font-medium text-red-700 hover:text-red-800 transition-colors cursor-pointer"
                        >
                          Forfeit
                        </button>
                      ) : (
                        <span className="text-xs text-[#64748B]">Locked</span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
