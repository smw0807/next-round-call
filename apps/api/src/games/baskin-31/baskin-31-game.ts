import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";

const losingNumber = 31;
type Player = { id: string; nickname: string };
type Move = { playerId: string; from: number; to: number };
export type CompletedBaskin31Round = {
  kind: "baskin-31";
  roundId: string;
  players: Player[];
  moves: Move[];
  loserId: string;
};

export class Baskin31Game {
  readonly kind = "baskin-31";
  readonly roundId = randomUUID();
  private readonly moves: Move[] = [];
  private outcome: {
    result: CompletedBaskin31Round;
    finishedAt: string;
    pointsByParticipantId: ReadonlyMap<string, number>;
  } | null = null;

  constructor(private readonly players: Player[]) {}

  get stage(): "counting" | "result" { return this.outcome ? "result" : "counting"; }
  get completedRound() { return this.outcome; }
  private get lastNumber() { return this.moves.at(-1)?.to ?? 0; }
  private get currentPlayerId() {
    return this.outcome ? null : this.players[this.moves.length % this.players.length].id;
  }

  // 말할 개수만 받아 시작·끝 숫자를 서버에서 정하고, 한 바퀴 뒤 늦게 도착한 이전 차례의 요청도 거절한다.
  act(playerId: string, action: Record<string, unknown>) {
    if (!this.players.some(player => player.id === playerId)) {
      throw new ForbiddenException("이번 판은 관전 중이에요. 다음 판부터 참여할 수 있어요.");
    }
    if (action.type !== "say") throw new BadRequestException("지원하지 않는 베스킨라빈스31 행동이에요.");
    if (this.outcome) throw new ConflictException("이미 끝난 판이에요.");
    const { expectedLastNumber, count } = action;
    if (typeof expectedLastNumber !== "number" || !Number.isInteger(expectedLastNumber) ||
        expectedLastNumber < 0 || expectedLastNumber >= losingNumber) {
      throw new BadRequestException("마지막으로 확인한 숫자를 함께 보내 주세요.");
    }
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 3) {
      throw new BadRequestException("한 번에 말할 숫자의 개수는 1~3개예요.");
    }
    if (expectedLastNumber !== this.lastNumber) throw new ConflictException("숫자가 바뀌었어요. 현재 차례를 확인해 주세요.");
    if (playerId !== this.currentPlayerId) throw new ConflictException("지금은 내 차례가 아니에요.");
    const to = expectedLastNumber + count;
    if (to > losingNumber) throw new BadRequestException("31을 넘어갈 수 없어요.");
    this.moves.push({ playerId, from: expectedLastNumber + 1, to });
    if (to === losingNumber) {
      const winners = this.players.filter(player => player.id !== playerId);
      this.outcome = {
        result: { kind: this.kind, roundId: this.roundId, players: this.players, moves: [...this.moves], loserId: playerId },
        finishedAt: new Date().toISOString(),
        pointsByParticipantId: new Map(winners.map(player => [player.id, 1])),
      };
    }
  }

  // 관전자와 재접속한 참가자 모두 같은 공개 기록과 다음 차례를 본다.
  snapshot() {
    return {
      kind: this.kind, roundId: this.roundId, stage: this.stage, players: this.players,
      lastNumber: this.lastNumber, currentPlayerId: this.currentPlayerId,
      moves: [...this.moves], loserId: this.outcome?.result.loserId ?? null,
    };
  }
}
