import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";

const numbers = [1, 2, 3, 4, 5, 6];
const turnCount = 3;
const choosingMs = 10_000;
const revealIntervalMs = 1_000;
const finalRevealMs = 2_000;

type Player = { id: string; nickname: string };
type NumberGroup = { number: number; playerIds: string[] };
type TurnResult = { turnNumber: number; groups: NumberGroup[]; winnerId: string | null };
type Standing = { playerId: string; wins: number; awarded: boolean };
export type CompletedNunchiNumberRound = {
  kind: "nunchi-number";
  roundId: string;
  players: Player[];
  rounds: TurnResult[];
  standings: Standing[];
};
type Phase =
  | { stage: "choosing"; endsAt: number }
  | { stage: "revealing"; endsAt: number; groups: NumberGroup[]; visibleCount: number; nextAt: number }
  | { stage: "result"; endsAt: null };
type StoredNunchiNumber = {
  kind: "nunchi-number"; roundId: string; players: Player[]; picks: [string, number][];
  rounds: TurnResult[]; turnNumber: number; phase: Phase;
  outcome: { standings: Standing[]; finishedAt: string } | null;
};

export class NunchiNumberGame {
  readonly kind = "nunchi-number";
  readonly roundId: string;
  private readonly players: Player[];
  private readonly picks: Map<string, number>;
  private readonly rounds: TurnResult[];
  private turnNumber = 1;
  private phase: Phase;
  private outcome: {
    result: CompletedNunchiNumberRound;
    finishedAt: string;
    pointsByParticipantId: ReadonlyMap<string, number>;
  } | null = null;

  constructor(source: Player[] | StoredNunchiNumber) {
    if (Array.isArray(source)) {
      this.roundId = randomUUID();
      this.players = source;
      this.picks = new Map();
      this.rounds = [];
      this.phase = { stage: "choosing", endsAt: Date.now() + choosingMs };
      return;
    }
    this.roundId = source.roundId;
    this.players = source.players;
    this.picks = new Map(source.picks);
    this.rounds = source.rounds;
    this.turnNumber = source.turnNumber;
    this.phase = source.phase;
    if (source.outcome) this.recordResult(source.outcome.standings, source.outcome.finishedAt);
  }

  // 아직 공개되지 않은 선택과 다음 숫자의 공개 시각까지 서버 전용 저장 문서에 담는다.
  persist(): StoredNunchiNumber {
    return {
      kind: this.kind, roundId: this.roundId, players: this.players, picks: [...this.picks],
      rounds: this.rounds, turnNumber: this.turnNumber, phase: this.phase,
      outcome: this.outcome && { standings: this.outcome.result.standings, finishedAt: this.outcome.finishedAt },
    };
  }

  // 정상적인 마감과 공개 범위인지 확인한 후, 재시작 전 라운드의 시각을 그대로 이어간다.
  static restore(state: StoredNunchiNumber): NunchiNumberGame {
    const phase = state.phase;
    const finished = phase.stage === "result";
    if (state.kind !== "nunchi-number" || !state.roundId || !Number.isInteger(state.turnNumber) ||
        state.turnNumber < 1 || state.turnNumber > turnCount || finished !== Boolean(state.outcome) ||
        state.rounds.length !== state.turnNumber - (finished ? 0 : 1)) {
      throw new Error("저장된 눈치 넘버 진행 상태를 확인할 수 없습니다.");
    }
    if (finished) {
      if (phase.endsAt !== null || state.turnNumber !== turnCount) throw new Error("저장된 결과가 올바르지 않습니다.");
    } else if (!["choosing", "revealing"].includes(phase.stage) || !Number.isSafeInteger(phase.endsAt)) {
      throw new Error("저장된 눈치 넘버 마감을 확인할 수 없습니다.");
    }
    if (phase.stage === "revealing" && (phase.groups.length !== numbers.length ||
        !Number.isInteger(phase.visibleCount) || phase.visibleCount < 1 || phase.visibleCount > numbers.length ||
        !Number.isSafeInteger(phase.nextAt) || phase.nextAt > phase.endsAt)) {
      throw new Error("저장된 숫자 공개 순서를 확인할 수 없습니다.");
    }
    return new NunchiNumberGame(state);
  }

  get stage() { return this.phase.stage; }
  get nextDeadline() { return this.phase.stage === "revealing" ? this.phase.nextAt : this.phase.endsAt; }
  get completedRound() { return this.outcome; }
  get canCancel() { return this.turnNumber < turnCount || this.stage === "choosing"; }

  // 이전 라운드에서 보낸 요청이나 다른 탭의 재시도가 확정한 숫자를 바꾸지 못하게 한다.
  act(playerId: string, action: Record<string, unknown>) {
    if (!this.players.some(player => player.id === playerId)) throw new ForbiddenException("관전 중에는 숫자를 고를 수 없어요.");
    if (action.type !== "pick") throw new BadRequestException("지원하지 않는 눈치 넘버 행동이에요.");
    const now = Date.now();
    if (this.phase.stage !== "choosing" || now >= this.phase.endsAt) throw new ConflictException("숫자 선택이 마감됐어요.");
    if (action.turnNumber !== this.turnNumber) throw new ConflictException("라운드가 바뀌었어요. 현재 라운드를 확인해 주세요.");
    const number = action.number;
    if (typeof number !== "number" || !numbers.includes(number)) throw new BadRequestException("1부터 6까지의 정수 중 하나를 골라 주세요.");
    const previous = this.picks.get(playerId);
    if (previous === number) return false;
    if (previous !== undefined) throw new ConflictException("이미 숫자를 확정했어요.");
    this.picks.set(playerId, number);
    if (this.picks.size === this.players.length) this.beginReveal(now);
    return true;
  }

  // 모든 참가자가 제출하거나 제한 시간이 끝나면 낮은 숫자부터 공개한다. 미제출자는 어느 숫자에도 포함되지 않는다.
  private beginReveal(start: number) {
    const groups = numbers.map(number => ({
      number, playerIds: this.players.filter(player => this.picks.get(player.id) === number).map(player => player.id),
    }));
    this.phase = {
      stage: "revealing", groups, visibleCount: 1, nextAt: start + revealIntervalMs,
      endsAt: start + (groups.length - 1) * revealIntervalMs + finalRevealMs,
    };
  }

  // 타이머가 늦게 실행돼도 각 전환은 원래 예정된 마감을 기준으로 이어간다.
  advance(now: number): boolean {
    let deadline = this.nextDeadline;
    let changed = false;
    while (deadline !== null && deadline <= now) {
      const phase = this.phase;
      if (phase.stage === "choosing") {
        this.beginReveal(deadline);
      } else if (phase.stage === "revealing") {
        if (phase.visibleCount < phase.groups.length) {
          phase.visibleCount++;
          phase.nextAt = phase.visibleCount === phase.groups.length ? phase.endsAt : deadline + revealIntervalMs;
        } else {
          this.finishTurn(phase.groups, deadline);
        }
      }
      deadline = this.nextDeadline;
      changed = true;
    }
    return changed;
  }

  // 가장 작은 단독 숫자만 승리하며, 세 라운드의 1승 이상 공동 최다 승자 모두에게 방 점수 1점을 부여한다.
  private finishTurn(groups: NumberGroup[], deadline: number) {
    const winnerId = groups.find(group => group.playerIds.length === 1)?.playerIds[0] ?? null;
    this.rounds.push({ turnNumber: this.turnNumber, groups, winnerId });
    if (this.turnNumber < turnCount) {
      this.turnNumber++;
      this.picks.clear();
      this.phase = { stage: "choosing", endsAt: deadline + choosingMs };
      return;
    }
    const scores = this.players.map(player => ({
      playerId: player.id, wins: this.rounds.filter(turn => turn.winnerId === player.id).length,
    })).sort((a, b) => b.wins - a.wins);
    const standings = scores.map(row => ({ ...row, awarded: row.wins > 0 && row.wins === scores[0].wins }));
    this.recordResult(standings, new Date(deadline).toISOString());
    this.phase = { stage: "result", endsAt: null };
  }

  // 확정된 승수와 순위에서 방 점수를 받을 참가자를 구성한다.
  private recordResult(standings: Standing[], finishedAt: string) {
    this.outcome = {
      result: { kind: this.kind, roundId: this.roundId, players: this.players, rounds: this.rounds, standings },
      finishedAt,
      pointsByParticipantId: new Map(standings.filter(row => row.awarded).map(row => [row.playerId, 1])),
    };
  }

  // 전체 제출 수와 본인의 선택은 복구하되, 아직 공개할 차례가 오지 않은 숫자와 이름은 응답에서 제외한다.
  snapshot(viewerId: string) {
    const phase = this.phase;
    return {
      kind: this.kind, roundId: this.roundId, stage: phase.stage, turnNumber: this.turnNumber,
      players: this.players, serverNow: Date.now(), endsAt: phase.endsAt,
      myPick: this.picks.get(viewerId) ?? null, submittedCount: this.picks.size,
      groups: phase.stage === "revealing" ? phase.groups.slice(0, phase.visibleCount) : [],
      rounds: [...this.rounds], standings: this.outcome?.result.standings ?? [],
    };
  }
}
