import type { GameId } from "../../room-api";

export const gameOptions: Record<GameId, { id: GameId; title: string; minimumPlayers: number; maximumPlayers?: number; description: string }> = {
  liar: {
    id: "liar", title: "단어 라이어", minimumPlayers: 3,
    description: "한 명씩 힌트를 남기고, 제시어를 모르는 라이어를 투표로 찾아보세요.",
  },
  oddbid: {
    id: "oddbid", title: "OddBid 경매", minimumPlayers: 3, maximumPlayers: 6,
    description: "100코인으로 물건 5개에 입찰하고, 나만의 비밀 임무를 달성해 보세요.",
  },
  "nunchi-number": {
    id: "nunchi-number", title: "눈치 넘버", minimumPlayers: 3, maximumPlayers: 6,
    description: "10초 안에 숫자를 고르세요. 혼자 고른 가장 작은 숫자가 이겨요.",
  },
  "baskin-31": {
    id: "baskin-31", title: "베스킨라빈스31", minimumPlayers: 2,
    description: "차례대로 숫자를 1~3개씩 이어 말하세요. 31을 말하면 패배하고, 다른 참가자는 1점씩 얻어요.",
  },
  "one-more-card": {
    id: "one-more-card", title: "한 장 더?", minimumPlayers: 2, maximumPlayers: 8,
    description: "보석을 챙겨 나갈지, 다음 카드까지 남을지 결정하세요. 세 번의 탐험에서 가장 많이 챙기면 이겨요.",
  },
};
