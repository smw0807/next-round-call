import { randomInt, randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";

type Trap = "snake" | "rock" | "fire";
type Card = { type: "gems"; amount: number } | { type: "trap"; trap: Trap };
type Player = { id: string; nickname: string };
type Choice = "leave" | "continue";
type Explorer = { playerId: string; banked: number; carrying: number; exploring: boolean };
type Expedition = {
  number: number;
  cards: Card[];
  endReason: "returned" | "trap";
  gains: { playerId: string; gems: number }[];
};
type CompletedRound = {
  kind: "one-more-card";
  roundId: string;
  players: Player[];
  expeditions: Expedition[];
  standings: { playerId: string; gems: number; awarded: boolean }[];
};

const expeditionCount = 3;
const gemAmounts = [8, 9, 12, 15, 18, 21, 24];
const traps: readonly Trap[] = ["snake", "rock", "fire"];

/**
 * 첫 카드는 보석 중에서 뽑고 나머지 자리는 남은 카드 전체에서 하나씩 추첨한다.
 * @example const deck = createExpeditionDeck();
 */
const createExpeditionDeck = (): Card[] => {
  const deck: Card[] = gemAmounts.map(amount => ({ type: "gems", amount }));
  for (const trap of traps) deck.push({ type: "trap", trap }, { type: "trap", trap });
  for (let index = 0; index < deck.length - 1; index++) {
    const next = randomInt(index, index === 0 ? gemAmounts.length : deck.length);
    [deck[index], deck[next]] = [deck[next], deck[index]];
  }
  return deck;
};

export class OneMoreCardGame {
  readonly kind = "one-more-card";
  readonly roundId: string;
  private readonly explorers: Explorer[];
  private readonly choices: Map<string, Choice>;
  private readonly gains: Map<string, number>;
  private readonly expeditions: Expedition[];
  private deck: readonly Card[] = [];
  private expeditionNumber = 0;
  private cardNumber = 0;
  private outcome: {
    result: CompletedRound;
    finishedAt: string;
    pointsByParticipantId: ReadonlyMap<string, number>;
  } | null = null;

  constructor(private readonly players: Player[], private readonly createDeck: () => readonly Card[] = createExpeditionDeck,
      saved?: ReturnType<OneMoreCardGame["persist"]>) {
    this.roundId = saved?.roundId ?? randomUUID();
    this.explorers = saved ? saved.explorers.map(row => ({ ...row }))
      : players.map(({ id }) => ({ playerId: id, banked: 0, carrying: 0, exploring: true }));
    this.choices = new Map(saved?.choices);
    this.gains = new Map(saved?.gains);
    this.expeditions = saved ? [...saved.expeditions] : [];
    if (saved) {
      this.deck = saved.deck;
      this.cardNumber = saved.cardNumber;
      this.expeditionNumber = saved.expeditionNumber;
      if (saved.finishedAt) this.finishRound(saved.finishedAt);
    } else {
      this.startExpedition();
    }
  }

  // 다음 공개 카드와 미결 선택은 같은 탐험을 이어가기 위한 서버 저장 상태에만 포함한다.
  persist() {
    return {
      kind: this.kind, roundId: this.roundId, players: this.players, explorers: this.explorers,
      choices: [...this.choices], gains: [...this.gains], expeditions: this.expeditions,
      deck: this.deck, expeditionNumber: this.expeditionNumber, cardNumber: this.cardNumber,
      finishedAt: this.outcome?.finishedAt ?? null,
    } as const;
  }

  // 진행 중인 탐험의 덱은 다시 섞지 않고 다음 탐험을 시작할 때 새 덱을 뽑는다.
  static restore(saved: ReturnType<OneMoreCardGame["persist"]>) {
    if (!saved.roundId || !Number.isInteger(saved.cardNumber) || saved.cardNumber < 1 || saved.cardNumber > saved.deck.length ||
        !Number.isInteger(saved.expeditionNumber) || saved.expeditionNumber < 1 || saved.expeditionNumber > expeditionCount ||
        saved.expeditions.length !== saved.expeditionNumber - (saved.finishedAt ? 0 : 1) ||
        saved.explorers.length !== saved.players.length || !Array.isArray(saved.choices) || !Array.isArray(saved.gains)) {
      throw new Error("저장된 카드 탐험의 진행 상태를 확인할 수 없습니다.");
    }
    return new OneMoreCardGame(saved.players, createExpeditionDeck, saved);
  }

  get stage(): "choosing" | "result" { return this.outcome ? "result" : "choosing"; }
  get completedRound() { return this.outcome; }

  // 탐험·카드 번호가 일치할 때만 최초 선택을 확정한다. 같은 카드의 재시도는 정산을 반복하지 않는다.
  act(playerId: string, action: Record<string, unknown>) {
    const explorer = this.explorers.find(row => row.playerId === playerId);
    if (!explorer) throw new ForbiddenException("관전 중에는 탐험 선택에 참여할 수 없어요.");
    if (this.outcome) throw new ConflictException("이미 끝난 판이에요.");
    const { choice, expeditionNumber, cardNumber } = action;
    if (action.type !== "choose" || (choice !== "leave" && choice !== "continue")) {
      throw new BadRequestException("챙겨 나가기 또는 한 장 더를 선택해 주세요.");
    }
    if (typeof expeditionNumber !== "number" || !Number.isSafeInteger(expeditionNumber) || expeditionNumber < 1 ||
        typeof cardNumber !== "number" || !Number.isSafeInteger(cardNumber) || cardNumber < 1) {
      throw new BadRequestException("탐험 번호와 카드 번호를 확인해 주세요.");
    }
    if (expeditionNumber !== this.expeditionNumber || cardNumber !== this.cardNumber) {
      throw new ConflictException("탐험이나 카드가 바뀌었어요. 현재 선택을 확인해 주세요.");
    }
    if (!explorer.exploring) throw new ForbiddenException("이미 보석을 챙겨 나왔어요. 다음 탐험에서 참여할 수 있어요.");
    if (this.choices.get(playerId) === choice) return false;
    if (this.choices.has(playerId)) throw new ConflictException("이 카드의 선택을 이미 확정했어요.");
    this.choices.set(playerId, choice);
    if (this.explorers.every(row => !row.exploring || this.choices.has(row.playerId))) this.resolveChoices();
    return true;
  }

  // 이전 탐험에서 확보한 보석은 유지하고 모든 참가자가 새 덱의 첫 카드부터 함께 출발한다.
  private startExpedition() {
    this.expeditionNumber++;
    this.cardNumber = 0;
    this.deck = this.createDeck();
    this.gains.clear();
    for (const explorer of this.explorers) explorer.exploring = true;
    this.revealNextCard();
  }

  // 전원의 선택을 모은 뒤 귀환자의 보석부터 확보해 방금 나간 사람이 다음 카드의 영향을 받지 않게 한다.
  private resolveChoices() {
    for (const explorer of this.explorers) {
      if (this.choices.get(explorer.playerId) === "leave") {
        this.gains.set(explorer.playerId, explorer.carrying);
        explorer.banked += explorer.carrying;
        explorer.carrying = 0;
        explorer.exploring = false;
      }
    }
    this.choices.clear();
    if (this.explorers.some(row => row.exploring)) this.revealNextCard();
    else this.finishExpedition("returned");
  }

  // 같은 탐험에서 앞서 나온 함정이 반복되면 그 순간 남은 참가자들의 보석만 잃는다.
  private revealNextCard() {
    const card = this.deck[this.cardNumber];
    this.cardNumber++;
    if (card.type === "trap") {
      const previous = this.deck.slice(0, this.cardNumber - 1);
      if (previous.some(seen => seen.type === "trap" && seen.trap === card.trap)) this.finishExpedition("trap");
      return;
    }
    const active = this.explorers.filter(row => row.exploring);
    const share = Math.floor(card.amount / active.length);
    for (const explorer of active) explorer.carrying += share;
  }

  // 탐험 기록에는 이번에 확보한 보석만 남기고, 세 번째 기록이 쌓이면 누적 확보량으로 공동 우승을 판정한다.
  private finishExpedition(endReason: Expedition["endReason"]) {
    this.expeditions.push({
      number: this.expeditionNumber, cards: this.deck.slice(0, this.cardNumber), endReason,
      gains: this.explorers.map(({ playerId }) => ({ playerId, gems: this.gains.get(playerId) ?? 0 })),
    });
    for (const explorer of this.explorers) {
      explorer.carrying = 0;
      explorer.exploring = false;
    }
    if (this.expeditionNumber < expeditionCount) {
      this.startExpedition();
      return;
    }
    this.finishRound(new Date().toISOString());
  }

  // 마지막 탐험에서 확정한 잔액과 종료 시각으로 득점 결과를 구성한다.
  private finishRound(finishedAt: string) {
    const highest = Math.max(...this.explorers.map(row => row.banked));
    const standings = this.explorers.map(({ playerId, banked }) =>
      ({ playerId, gems: banked, awarded: banked === highest })).sort((a, b) => b.gems - a.gems);
    this.outcome = {
      result: { kind: this.kind, roundId: this.roundId, players: this.players, expeditions: this.expeditions, standings },
      finishedAt,
      pointsByParticipantId: new Map(standings.filter(row => row.awarded).map(row => [row.playerId, 1])),
    };
  }

  // 공개한 카드와 정산된 상태만 내보내며, 아직 모으는 중인 선택은 제출 수와 요청자 본인의 값만 알린다.
  snapshot(viewerId: string) {
    return {
      kind: this.kind, roundId: this.roundId, stage: this.stage, players: this.players,
      expeditionNumber: this.expeditionNumber, cards: this.deck.slice(0, this.cardNumber),
      explorers: this.explorers.map(row => ({ ...row })), submittedCount: this.choices.size,
      myChoice: this.choices.get(viewerId) ?? null, expeditions: [...this.expeditions],
      standings: this.outcome?.result.standings ?? [],
    };
  }
}
