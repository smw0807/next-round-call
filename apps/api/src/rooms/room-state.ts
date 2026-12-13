import { randomUUID } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";
import type { AccountHistoryService, HistoryRow } from "../account-history/account-history.service.js";
import type { Baskin31Game } from "../games/baskin-31/baskin-31-game.js";
import type { LiarGame } from "../games/liar/liar-game.js";
import { LiarWordPool } from "../games/liar/liar-word-pool.js";
import type { NunchiNumberGame } from "../games/nunchi-number/nunchi-number-game.js";
import type { OddBidGame } from "../games/oddbid/oddbid-game.js";
import type { OneMoreCardGame } from "../games/one-more-card/one-more-card-game.js";
import { MatchAccounts } from "./match-accounts.js";
import type { rankMembers } from "./room-scoring.js";

type Participant = { id: string; nickname: string };
type Connection = { closed: boolean; expiresAt: number };
export type Account = Awaited<ReturnType<AccountHistoryService["identify"]>>;
export type Membership = {
  participant: Participant;
  totalScore: number;
  matchScore: number;
  joiningUntil: number;
  connections: Map<string, Connection>;
  account: Account;
  accountRequestNumber: number;
  checkingAccount?: Promise<Account>;
  accountUnavailable?: boolean;
};
export type TimedGame = OddBidGame | NunchiNumberGame;
export type RoomGame = LiarGame | TimedGame | Baskin31Game | OneMoreCardGame;
export type CompletedMatch = {
  matchNumber: number;
  gameId: RoomGame["kind"];
  targetScore: number;
  winnerIds: string[];
  leaderboard: ReturnType<typeof rankMembers>;
};
export type Room = {
  id: string;
  phase: "waiting" | "playing" | "finished";
  matchNumber: number;
  matchGameId: RoomGame["kind"] | null;
  matchHistory: readonly CompletedMatch[];
  targetScore: number;
  finalWinnerIds: string[];
  participantsBySession: Map<string, Membership>;
  host: Membership | undefined;
  hostReconnectUntil: number;
  game: RoomGame | null;
  gameTimer?: NodeJS.Timeout;
  saved?: { version: number; state: string };
  retrySave?: boolean;
  historyToSave?: HistoryRow[];
  liarWordPool: LiarWordPool;
  gameRevision: number;
  previousResult: NonNullable<RoomGame["completedRound"]>["result"] | null;
  roundAccounts: Map<string, string | null>;
  matchAccounts: MatchAccounts;
};

export const presenceTimeoutMs = 15_000;

/**
 * 방 생성·입장 직후에는 대기실이 첫 접속 확인을 보낼 동안만 임시로 표시한다.
 * @example const host = createMembership("별");
 */
export const createMembership = (nickname: string): Membership => ({
  participant: { id: randomUUID(), nickname },
  totalScore: 0,
  matchScore: 0,
  joiningUntil: Date.now() + presenceTimeoutMs,
  connections: new Map(),
  account: null,
  accountRequestNumber: 0,
});

// 다음 판에 필요한 방 설정, 확정 점수, 계정 귀속과 추첨 기록을 보존한다. 각 탭은 재시작 후 접속을 다시 알린다.
const roomRecord = (room: Room) => ({
  format: 1, phase: room.phase, matchNumber: room.matchNumber, matchGameId: room.matchGameId,
  matchHistory: room.matchHistory, targetScore: room.targetScore, finalWinnerIds: room.finalWinnerIds,
  hostId: room.host?.participant.id ?? null, hostReconnectUntil: room.hostReconnectUntil,
  gameRevision: room.gameRevision, interruptedRound: !!room.game && room.game.stage !== "result",
  previousResult: room.previousResult, drawnWords: room.liarWordPool.drawnWords(),
  completedSeats: room.matchAccounts.completedSeats(),
  members: [...room.participantsBySession].map(([session, member]) => ({
    session, participant: member.participant, totalScore: member.totalScore, matchScore: member.matchScore,
  })),
} as const);

/**
 * 방 변경과 판별 점수 반영을 원자적으로 저장할 서버 전용 문서를 만든다.
 * @example const state = serializeRoom(room);
 */
export const serializeRoom = (room: Room) => JSON.stringify(roomRecord(room));

/**
 * 같은 방과 입장 순서를 복원한다. 미완료 판의 행동은 폐기하고 기존 경기에서 다음 판을 열 수 있게 한다.
 * @example const room = restoreRoom(id, stored);
 */
export const restoreRoom = (id: string, saved: { version: number; state: string }): Room => {
  try {
    // 이 문서는 DB에서 서버만 쓸 수 있다. 형식이 다른 배포의 상태를 덮어쓰지 않는다.
    const record: ReturnType<typeof roomRecord> = JSON.parse(saved.state);
    if (record.format !== 1 || !["waiting", "playing", "finished"].includes(record.phase) ||
        !Number.isSafeInteger(record.gameRevision) || !record.members.length) throw new Error();
    const participantsBySession = new Map<string, Membership>();
    let host: Membership | undefined;
    for (const { session, participant, matchScore, totalScore } of record.members) {
      const member: Membership = {
        participant, matchScore, totalScore, joiningUntil: 0, connections: new Map(),
        account: null, accountRequestNumber: 0,
      };
      participantsBySession.set(session, member);
      if (participant.id === record.hostId) host = member;
    }
    return {
      id, saved, phase: record.phase, matchNumber: record.matchNumber, matchGameId: record.matchGameId,
      matchHistory: record.matchHistory, targetScore: record.targetScore, finalWinnerIds: record.finalWinnerIds,
      // 방장보다 다른 탭이 먼저 재연결될 수 있다. 명시적으로 떠난 방장의 기존 기한은 연장하지 않는다.
      host, hostReconnectUntil: host ? record.hostReconnectUntil || Date.now() + presenceTimeoutMs : 0,
      participantsBySession, gameRevision: record.gameRevision + (record.interruptedRound ? 1 : 0),
      game: null, previousResult: record.previousResult, liarWordPool: new LiarWordPool(record.drawnWords),
      matchAccounts: new MatchAccounts(record.completedSeats), roundAccounts: new Map(),
    };
  } catch {
    throw new ServiceUnavailableException("저장된 방 형식을 확인할 수 없어요. 잠시 후 다시 시도해 주세요.");
  }
};
