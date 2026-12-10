import type { GameId } from "../../room-api";

export const gameOptions: Record<GameId, { id: GameId; title: string; minimumPlayers: number; description: string }> = {
  liar: {
    id: "liar", title: "단어 라이어", minimumPlayers: 3,
    description: "한 명씩 힌트를 남기고, 제시어를 모르는 라이어를 투표로 찾아보세요.",
  },
};
