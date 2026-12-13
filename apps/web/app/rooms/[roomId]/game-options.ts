import type { GameId } from "../../room-api";

type GameOption = {
  id: GameId;
  title: string;
  minimumPlayers: number;
  maximumPlayers?: number;
  description: string;
  rules: readonly string[];
  scoring: string;
};

/**
 * 게임을 시작할 수 있는 인원 범위를 표시한다.
 * @example formatPlayerCount(gameOptions.oddbid) // "3~6명"
 */
export const formatPlayerCount = (game: GameOption): string =>
  game.maximumPlayers === undefined
    ? `${game.minimumPlayers}명 이상`
    : `${game.minimumPlayers}~${game.maximumPlayers}명`;

export const gameOptions: Record<GameId, GameOption> = {
  liar: {
    id: "liar", title: "단어 라이어", minimumPlayers: 3,
    description: "한 명씩 힌트를 남기고, 제시어를 모르는 라이어를 투표로 찾아보세요.",
    rules: [
      "시민은 모두 같은 제시어를 보고, 라이어 한 명은 카테고리만 봐요.",
      "차례대로 힌트를 하나씩 남긴 뒤, 자신을 제외한 한 명을 라이어로 지목해 투표해요.",
      "라이어가 혼자 가장 많은 표를 받으면 마지막으로 제시어를 한 번 추측해요.",
    ],
    scoring: "마지막 추측이 틀리면 시민 모두 1점씩 얻어요. 라이어가 맞히거나, 시민이 가장 많은 표를 받거나, 최다 득표가 동률이면 라이어가 1점을 얻어요.",
  },
  oddbid: {
    id: "oddbid", title: "OddBid 경매", minimumPlayers: 3, maximumPlayers: 6,
    description: "100코인으로 물건 5개에 입찰하고, 나만의 비밀 임무를 달성해 보세요.",
    rules: [
      "각자 100코인과 비밀 임무 하나를 받고, 물건 5개를 차례로 경매해요.",
      "물건마다 25초 동안 내 잔액 안에서 현재가보다 높은 금액을 5코인 단위로 제시해요. 내가 최고 입찰자라면 다른 사람이 입찰할 때까지 기다려요.",
      "마감 때 가장 높은 금액을 부른 사람이 그만큼 지불하고 물건을 가져가요. 아무도 입찰하지 않으면 유찰돼요.",
    ],
    scoring: "경매 5회 후 남은 코인, 낙찰품 가치, 달성한 임무 보너스를 더해요. 합계 1위는 공동 1위를 포함해 방 점수를 1점씩 얻어요.",
  },
  "nunchi-number": {
    id: "nunchi-number", title: "눈치 넘버", minimumPlayers: 3, maximumPlayers: 6,
    description: "10초 안에 숫자를 고르세요. 혼자 고른 가장 작은 숫자가 이겨요.",
    rules: [
      "매 라운드 10초 안에 1부터 6 중 하나를 몰래 골라요. 시간을 넘기면 그 라운드만 쉬어요.",
      "두 명 이상 고른 숫자는 빠지고, 혼자 고른 숫자 중 가장 작은 숫자가 이겨요.",
      "혼자 고른 숫자가 없으면 그 라운드는 승자 없이 끝나요.",
    ],
    scoring: "세 라운드에서 가장 많이 이긴 사람은 동률이어도 모두 1점씩 얻어요. 세 라운드 모두 승자가 없으면 전원 0점이에요.",
  },
  "baskin-31": {
    id: "baskin-31", title: "베스킨라빈스31", minimumPlayers: 2,
    description: "차례대로 숫자를 1~3개씩 이어 말하세요. 31을 말하면 패배하고, 다른 참가자는 1점씩 얻어요.",
    rules: [
      "방에 들어온 순서대로 돌아가며 1부터 세요. 자기 차례에는 연속된 숫자를 1~3개 말해요.",
      "앞사람이 28까지 말했다면 29와 30을 말해 다음 사람에게 31을 넘길 수 있어요.",
    ],
    scoring: "31을 말하면 즉시 판이 끝나요. 그 사람은 0점, 함께 플레이한 나머지 사람은 모두 1점씩 얻어요.",
  },
  "one-more-card": {
    id: "one-more-card", title: "한 장 더?", minimumPlayers: 2, maximumPlayers: 8,
    description: "보석을 챙겨 나갈지, 다음 카드까지 남을지 결정하세요. 세 번의 탐험에서 가장 많이 챙기면 이겨요.",
    rules: [
      "보석 카드가 나오면 탐험에 남은 사람끼리 보석을 똑같이 나눠 들고, 나머지는 버려요.",
      "카드가 나올 때마다 몰래 선택해요. ‘챙겨 나가기’로 보석을 확보하거나 ‘한 장 더’로 다음 카드를 기다려요.",
      "한 탐험에서 같은 종류의 함정이 두 번 나오면 남은 사람은 들고 있던 보석을 모두 잃어요. 앞서 챙겨 나간 보석은 안전해요.",
    ],
    scoring: "세 번의 탐험에서 확보한 보석 합계가 가장 높은 사람은 모두 1점씩 얻어요. 전원 0개로 동점이어도 모두 1점씩 얻어요.",
  },
};
