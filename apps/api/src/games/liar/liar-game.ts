import { randomInt, randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import type { LiarPrompt } from "./liar-word-pool.js";

type Player = { id: string; nickname: string };
type Clue = { playerId: string; text: string };
type Result = {
  winner: "citizens" | "liar";
  reason: "tie" | "wrongSuspect" | "correctGuess" | "wrongGuess";
  liarId: string;
  word: string;
  guess: string | null;
};
export type CompletedLiarRound = Result & {
  roundId: string;
  liarNickname: string;
  liarNumber: number;
};

/**
 * 힌트와 추측을 한 줄로 입력받고 정규화한 뒤 문자 수를 검사한다.
 * @example readText("  반짝이는 물건  ", 80, "힌트")
 */
const readText = (input: unknown, limit: number, label: string): string => {
  if (typeof input !== "string" || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(input)) {
    throw new BadRequestException(`${label} 입력에는 표시 가능한 한 줄의 텍스트가 필요해요.`);
  }
  const text = input.normalize("NFC").trim();
  if (!text || [...text].length > limit) {
    throw new BadRequestException(`${label} 입력은 1~${limit}자까지 가능해요.`);
  }
  return text;
};

export class LiarGame {
  readonly kind = "liar";
  readonly roundId: string;
  private readonly liar: Player;
  private readonly clues: Clue[];
  private readonly votes: Map<string, string>;
  private outcome: { result: Result; finishedAt: string } | null;

  // 역할과 제시어는 서버가 정하고 라운드가 끝날 때까지 바꾸지 않는다.
  constructor(private readonly players: Player[], private readonly prompt: LiarPrompt, saved?: ReturnType<LiarGame["persist"]>) {
    this.roundId = saved?.roundId ?? randomUUID();
    const liar = saved ? players.find(player => player.id === saved.liarId) : players[randomInt(players.length)];
    if (!liar) throw new Error("라이어가 이번 판의 참가 명단에 없습니다.");
    this.liar = liar;
    this.clues = saved ? [...saved.clues] : [];
    this.votes = new Map(saved?.votes);
    this.outcome = saved?.outcome ?? null;
  }

  // 서버 저장용으로 역할과 개인 투표까지 기록한다. 참가자 응답은 snapshot에서 만든다.
  persist() {
    return {
      kind: this.kind, roundId: this.roundId, players: this.players, prompt: this.prompt, liarId: this.liar.id,
      clues: this.clues, votes: [...this.votes], outcome: this.outcome,
    } as const;
  }

  // 기존 명단에서 라이어를 찾아 같은 역할과 차례로 돌아간다.
  static restore(saved: ReturnType<LiarGame["persist"]>) {
    if (!saved.roundId || !saved.prompt.word || saved.clues.some((clue, index) => clue.playerId !== saved.players[index]?.id) ||
        !Array.isArray(saved.votes) || (saved.votes.length > 0 && saved.clues.length !== saved.players.length)) {
      throw new Error("저장된 라이어 게임의 차례를 확인할 수 없습니다.");
    }
    return new LiarGame(saved.players, saved.prompt, saved);
  }

  // 제출 기록으로 현재 단계를 결정해 마지막 제출과 단계 전환이 어긋나지 않게 한다.
  get stage(): "clues" | "vote" | "guess" | "result" {
    if (this.outcome) return "result";
    if (this.clues.length < this.players.length) return "clues";
    if (this.votes.size < this.players.length) return "vote";
    return "guess";
  }

  // 승패가 확정되면 시작 시 고정한 명단에서 득점자를 정하고 지난 판의 공개 결과를 만든다.
  get completedRound(): { result: CompletedLiarRound; finishedAt: string; pointsByParticipantId: ReadonlyMap<string, number> } | null {
    if (!this.outcome) return null;
    const { result, finishedAt } = this.outcome;
    const liarNumber = this.players.indexOf(this.liar) + 1;
    const winners = result.winner === "liar" ? [this.liar] : this.players.filter((player) => player.id !== this.liar.id);
    return {
      result: { ...result, roundId: this.roundId, liarNickname: this.liar.nickname, liarNumber }, finishedAt,
      pointsByParticipantId: new Map(winners.map((player) => [player.id, 1])),
    };
  }

  // 진행 중에는 세션 본인의 역할과 투표만 공개하고 제시어는 시민에게 전달한다.
  snapshot(viewerId: string) {
    const role = this.roleOf(viewerId);
    return {
      kind: this.kind,
      roundId: this.roundId,
      stage: this.stage,
      players: this.players,
      category: this.prompt.category,
      role,
      word: role === "civilian" ? this.prompt.word : null,
      clues: [...this.clues],
      turnId: this.players[this.clues.length]?.id ?? null,
      votesCast: this.votes.size,
      myVote: this.votes.get(viewerId) ?? null,
      result: this.outcome?.result ?? null,
    };
  }

  // 라운드 시작 후 입장한 사람은 공개 힌트를 볼 수 있지만 게임에 입력할 수 없다.
  act(playerId: string, action: Record<string, unknown>) {
    if (this.roleOf(playerId) === "spectator") {
      throw new ForbiddenException("이번 판은 관전 중이에요. 다음 판부터 참여할 수 있어요.");
    }
    switch (action.type) {
      case "clue": return this.giveClue(playerId, action.text);
      case "vote": return this.vote(playerId, action.targetId);
      case "guess": return this.guess(playerId, action.text);
      default: throw new BadRequestException("지원하지 않는 게임 행동입니다.");
    }
  }

  // 현재 접속 여부와 무관하게 고정된 라운드 명단으로 역할을 찾는다.
  private roleOf(id: string): "civilian" | "liar" | "spectator" {
    if (this.liar.id === id) return "liar";
    return this.players.some((player) => player.id === id) ? "civilian" : "spectator";
  }

  // 현재 차례의 참가자만 자신의 힌트 한 개를 추가할 수 있다.
  private giveClue(playerId: string, input: unknown) {
    if (this.stage !== "clues" || this.players[this.clues.length].id !== playerId) {
      throw new ConflictException("지금은 내 힌트를 제출할 차례가 아니에요.");
    }
    this.clues.push({ playerId, text: readText(input, 80, "힌트") });
  }

  // 마지막 표가 들어온 요청에서 집계해 동률, 오지목, 최종 추측 기회를 구분한다.
  private vote(playerId: string, targetId: unknown) {
    if (this.stage !== "vote" || this.votes.has(playerId)) {
      throw new ConflictException("현재 투표를 제출할 수 없어요.");
    }
    if (typeof targetId !== "string" || targetId === playerId || !this.players.some((player) => player.id === targetId)) {
      throw new BadRequestException("이번 판에 참여한 다른 사람을 선택해 주세요.");
    }
    this.votes.set(playerId, targetId);
    if (this.votes.size !== this.players.length) return;

    const counts = new Map<string, number>();
    let mostVotes = 0;
    for (const target of this.votes.values()) {
      const count = (counts.get(target) ?? 0) + 1;
      counts.set(target, count);
      mostVotes = Math.max(mostVotes, count);
    }
    const suspects = [...counts].filter(([, count]) => count === mostVotes);
    if (suspects.length > 1) this.finish("tie");
    else if (suspects[0][0] !== this.liar.id) this.finish("wrongSuspect");
  }

  // 단독 최다 득표로 지목된 라이어에게만 마지막 정답 추측을 한 번 허용한다.
  private guess(playerId: string, input: unknown) {
    if (this.liar.id !== playerId) throw new ForbiddenException("라이어만 제시어를 추측할 수 있어요.");
    if (this.stage !== "guess") throw new ConflictException("지금은 제시어를 추측할 수 없어요.");
    const guess = readText(input, 30, "추측");
    const correct = guess.replace(/\s/gu, "") === this.prompt.word.replace(/\s/gu, "");
    this.finish(correct ? "correctGuess" : "wrongGuess", guess);
  }

  // 결과에 승리한 팀과 이유, 이제 공개할 역할과 제시어를 기록한다.
  private finish(reason: Result["reason"], guess: string | null = null) {
    this.outcome = {
      finishedAt: new Date().toISOString(),
      result: { winner: reason === "wrongGuess" ? "citizens" : "liar", reason, liarId: this.liar.id, word: this.prompt.word, guess },
    };
  }
}
