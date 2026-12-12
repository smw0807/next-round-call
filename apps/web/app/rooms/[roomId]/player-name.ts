import type { Room } from "../../room-api";

/**
 * 동명이인은 방 입장 번호로 구분하고 본인 이름을 표시한다.
 * @example playerName(room, playerId)
 */
export const playerName = (room: Room, id: string) => {
  const player = room.leaderboard.find(member => member.id === id);
  if (!player) return "참가자";
  const shared = room.leaderboard.some(member => member.id !== id && member.nickname === player.nickname);
  return player.nickname + (shared ? ` (입장 ${player.memberNumber}번)` : "") + (id === room.viewerId ? " (나)" : "");
};
