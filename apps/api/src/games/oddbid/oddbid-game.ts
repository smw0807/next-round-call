import { randomInt, randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { auctionItems, auctionMissions, type AuctionItem, type Mission } from "./auction-catalog.js";

const lotCount = 5;
const firstBidWindowMs = 25_000;
const nextBidWindowMs = 10_000;
const revealMs = 4_000;
const bidStep = 5;

type Participant = { id: string; nickname: string };
type Bidder = Participant & { coins: number; mission: Mission };
type LotResult = { lotNumber: number; item: AuctionItem; winnerId: string | null; price: number };
type Standing = {
  playerId: string;
  nickname: string;
  rank: number;
  coins: number;
  itemScore: number;
  mission: Mission;
  missionScore: number;
  total: number;
};
export type CompletedOddBidRound = { kind: "oddbid"; roundId: string; standings: Standing[] };
type Bid = { playerId: string; amount: number };
type StoredOddBid = {
  kind: "oddbid"; roundId: string; players: Bidder[]; lots: AuctionItem[];
  lotResults: LotResult[]; lotIndex: number; auctionId: string; deadline: number | null;
  bidHistory: Bid[]; outcome: { standings: Standing[]; finishedAt: string } | null;
};

/**
 * 원본 목록을 보존하면서 중복 없이 원하는 개수만큼 추첨한다.
 * @example const lots = drawDistinct(auctionItems, 5);
 */
const drawDistinct = <T>(catalog: readonly T[], count: number): T[] => {
  const remaining = [...catalog];
  return Array.from({ length: count }, () => remaining.splice(randomInt(remaining.length), 1)[0]);
};

/**
 * 실제로 낙찰받은 물건과 최종 잔액으로 비밀 임무의 보너스를 계산한다.
 * @example scoreMission(mission, [winningLot.item], 75)
 */
export const scoreMission = (mission: Mission, items: AuctionItem[], coins: number): number => {
  if (mission.targetItem) return items.some(item => item.id === mission.targetItem) ? mission.bonus : 0;
  if (mission.id === "collector" && items.length >= 2) return mission.bonus;
  if (mission.id === "thrifty" && items.length > 0 && coins >= 60) return mission.bonus;
  return 0;
};

export class OddBidGame {
  readonly kind = "oddbid";
  readonly roundId: string;
  private readonly lots: AuctionItem[];
  private readonly players: Bidder[];
  private readonly lotResults: LotResult[] = [];
  private lotIndex = 0;
  private auctionId: string;
  private deadline: number | null;
  private highestBid = 0;
  private leader: Bidder | null = null;
  private bidHistory: Bid[] = [];
  private outcome: {
    result: CompletedOddBidRound;
    finishedAt: string;
    pointsByParticipantId: ReadonlyMap<string, number>;
  } | null = null;

  // 출품 순서와 별도로 비밀 임무를 추첨하며 한 세트 동안 같은 자리를 유지한다.
  constructor(source: Participant[] | StoredOddBid) {
    if (Array.isArray(source)) {
      this.roundId = randomUUID();
      this.auctionId = randomUUID();
      this.deadline = Date.now() + firstBidWindowMs;
      this.lots = drawDistinct(auctionItems, lotCount);
      const missions = drawDistinct(auctionMissions, source.length);
      this.players = source.map(({ id, nickname }, index) => ({ id, nickname, coins: 100, mission: missions[index] }));
      return;
    }
    this.roundId = source.roundId;
    this.auctionId = source.auctionId;
    this.deadline = source.deadline;
    this.lots = source.lots;
    this.players = source.players;
    this.lotResults = source.lotResults;
    this.lotIndex = source.lotIndex;
    this.bidHistory = source.bidHistory;
    const highest = this.bidHistory[0];
    if (highest) {
      const leader = this.players.find(player => player.id === highest.playerId);
      if (!leader) throw new Error("저장된 최고 입찰자를 확인할 수 없습니다.");
      this.highestBid = highest.amount;
      this.leader = leader;
    }
    if (source.outcome) this.recordResult(source.outcome.standings, source.outcome.finishedAt);
  }

  // 개인별 임무, 아직 공개하지 않은 물건, 입찰 마감을 서버 전용 저장 문서에 담는다.
  persist(): StoredOddBid {
    return {
      kind: this.kind, roundId: this.roundId, players: this.players, lots: this.lots,
      lotResults: this.lotResults, lotIndex: this.lotIndex, auctionId: this.auctionId,
      deadline: this.deadline, bidHistory: this.bidHistory,
      outcome: this.outcome && { standings: this.outcome.result.standings, finishedAt: this.outcome.finishedAt },
    };
  }

  // 정산된 물건 수와 다음 마감이 일치하는지 확인한 후, 다시 추첨하지 않고 같은 경매를 복원한다.
  static restore(state: StoredOddBid): OddBidGame {
    if (state.kind !== "oddbid" || !state.roundId || !state.auctionId || state.lots.length !== lotCount ||
        !Number.isInteger(state.lotIndex) || state.lotIndex < 0 || state.lotIndex >= lotCount ||
        ![state.lotIndex, state.lotIndex + 1].includes(state.lotResults.length) ||
        (state.outcome ? state.deadline !== null || state.lotResults.length !== lotCount : !Number.isSafeInteger(state.deadline))) {
      throw new Error("저장된 경매 진행 상태를 확인할 수 없습니다.");
    }
    return new OddBidGame(state);
  }

  get stage(): "auction" | "reveal" | "result" {
    if (this.outcome) return "result";
    return this.lotResults.length > this.lotIndex ? "reveal" : "auction";
  }

  get nextDeadline() { return this.deadline; }
  get completedRound() { return this.outcome; }

  // 마지막 낙찰이 끝난 뒤에는 결과 공개를 기다리는 동안에도 승점을 취소할 수 없다.
  get canCancel() { return this.lotResults.length < lotCount; }

  // 이전 마감을 기준으로 다음 마감을 산정해 늦은 타이머나 재접속도 같은 낙찰과 결과를 얻는다.
  advance(now: number): boolean {
    let changed = false;
    while (this.deadline !== null && this.deadline <= now) {
      const deadline = this.deadline;
      if (this.stage === "auction") {
        if (this.leader) this.leader.coins -= this.highestBid;
        this.lotResults.push({
          lotNumber: this.lotIndex + 1, item: this.lots[this.lotIndex],
          winnerId: this.leader?.id ?? null, price: this.highestBid,
        });
        this.deadline = deadline + revealMs;
      } else if (this.lotResults.length === lotCount) {
        this.finish(deadline);
        this.deadline = null;
      } else {
        this.lotIndex++;
        this.auctionId = randomUUID();
        this.highestBid = 0;
        this.leader = null;
        this.bidHistory = [];
        this.deadline = deadline + firstBidWindowMs;
      }
      changed = true;
    }
    return changed;
  }

  // 유효한 입찰을 받을 때마다 다른 참가자가 응찰할 시간을 다시 보장한다.
  act(playerId: string, action: Record<string, unknown>) {
    const bidder = this.players.find(player => player.id === playerId);
    if (!bidder) throw new ForbiddenException("관전 중에는 입찰할 수 없어요.");
    if (action.type !== "bid") throw new BadRequestException("지원하지 않는 경매 행동이에요.");
    const now = Date.now();
    if (this.stage !== "auction" || this.deadline === null || now >= this.deadline) {
      throw new ConflictException("이번 물건의 입찰이 마감됐어요.");
    }
    if (action.auctionId !== this.auctionId) throw new ConflictException("물건이 바뀌었어요. 현재 경매를 확인해 주세요.");
    const amount = action.amount;
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < bidStep || amount % bidStep !== 0) {
      throw new BadRequestException("입찰 금액은 5코인 단위의 양수여야 해요.");
    }
    if (this.leader === bidder) throw new ConflictException("이미 최고 입찰자예요.");
    if (amount < this.highestBid + bidStep) throw new ConflictException("최고가보다 5코인 이상 높게 입찰해 주세요.");
    if (amount > bidder.coins) throw new BadRequestException("보유 코인보다 많이 입찰할 수 없어요.");
    this.highestBid = amount;
    this.leader = bidder;
    this.bidHistory.unshift({ playerId, amount });
    this.deadline = now + nextBidWindowMs;
  }

  // 공개된 물건·낙찰만 보내고 진행 중인 임무는 요청자 자신의 것만 보낸다.
  snapshot(viewerId: string) {
    const viewer = this.players.find(player => player.id === viewerId);
    return {
      kind: this.kind, roundId: this.roundId, stage: this.stage,
      lotNumber: this.lotIndex + 1, auctionId: this.outcome ? null : this.auctionId,
      endsAt: this.deadline, serverNow: Date.now(), item: this.lots[this.lotIndex],
      highestBid: this.highestBid, highestBidderId: this.leader?.id ?? null,
      bidHistory: [...this.bidHistory],
      players: this.players.map(({ id, nickname, coins }) => ({ id, nickname, coins })),
      myMission: viewer?.mission ?? null, lotResults: [...this.lotResults],
      standings: this.outcome?.result.standings ?? [],
    };
  }

  // 코인이 달라도 경매 총점이 같은 참가자는 같은 순위이고, 오직 1위만 방 승점 1점을 받는다.
  private finish(deadline: number) {
    const standings = this.players.map(({ id, nickname, coins, mission }) => {
      const items = this.lotResults.filter(lot => lot.winnerId === id).map(lot => lot.item);
      const itemScore = items.reduce((sum, item) => sum + item.value, 0);
      const missionScore = scoreMission(mission, items, coins);
      return { playerId: id, nickname, coins, mission, itemScore, missionScore, total: coins + itemScore + missionScore, rank: 0 };
    }).sort((a, b) => b.total - a.total || b.coins - a.coins);
    standings.forEach((row, index) => {
      const previous = standings[index - 1];
      row.rank = previous?.total === row.total ? previous.rank : index + 1;
    });
    this.recordResult(standings, new Date(deadline).toISOString());
  }

  // 확정된 경매 순위에서 공동 1위의 방 승점을 구성한다.
  private recordResult(standings: Standing[], finishedAt: string) {
    this.outcome = {
      result: { kind: this.kind, roundId: this.roundId, standings },
      finishedAt,
      pointsByParticipantId: new Map(standings.filter(row => row.rank === 1).map(row => [row.playerId, 1])),
    };
  }
}
