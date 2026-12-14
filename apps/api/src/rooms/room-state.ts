import { randomUUID } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";
import type { AccountHistoryService, HistoryRow } from "../account-history/account-history.service.js";
import { Baskin31Game } from "../games/baskin-31/baskin-31-game.js";
import { LiarGame } from "../games/liar/liar-game.js";
import { LiarWordPool } from "../games/liar/liar-word-pool.js";
import { NunchiNumberGame } from "../games/nunchi-number/nunchi-number-game.js";
import { OddBidGame } from "../games/oddbid/oddbid-game.js";
import { OneMoreCardGame } from "../games/one-more-card/one-more-card-game.js";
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
  lastActivityAt: number;
  phase: "waiting" | "playing" | "finished";
  matchNumber: number;
  matchGameId: RoomGame["kind"] | null;
  pendingGame: { gameId: RoomGame["kind"]; targetScore: number } | null;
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

// 게임 내부 상태와 판 시작 때의 전적 소유자를 같은 방 버전에 기록한다. 각 탭은 복귀 후 접속을 다시 알린다.
const roomRecord = (room: Room) => ({
  format: 2, lastActivityAt: room.lastActivityAt, phase: room.phase, matchNumber: room.matchNumber, matchGameId: room.matchGameId,
  pendingGame: room.pendingGame, matchHistory: room.matchHistory, targetScore: room.targetScore, finalWinnerIds: room.finalWinnerIds,
  hostId: room.host?.participant.id ?? null, hostReconnectUntil: room.hostReconnectUntil,
  gameRevision: room.gameRevision, game: room.game?.persist() ?? null,
  roundAccounts: room.game ? [...room.roundAccounts] : [],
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

type RoomRecord = Omit<ReturnType<typeof roomRecord>, "pendingGame"> & { pendingGame?: Room["pendingGame"] };
type LegacyRoomRecord = Omit<RoomRecord, "format" | "game" | "roundAccounts"> & { format: 1; interruptedRound: boolean };

// 같은 종류의 엔진에만 저장 상태를 전달하며, 모르는 버전의 게임을 새 판으로 덮어쓰지 않는다.
const restoreGame = (state: RoomRecord["game"]): RoomGame | null => {
  if (state === null) return null;
  switch (state.kind) {
    case "liar": return LiarGame.restore(state);
    case "oddbid": return OddBidGame.restore(state);
    case "nunchi-number": return NunchiNumberGame.restore(state);
    case "baskin-31": return Baskin31Game.restore(state);
    case "one-more-card": return OneMoreCardGame.restore(state);
    default: throw new Error("저장된 게임 종류를 확인할 수 없습니다.");
  }
};

/**
 * 방과 현재 판을 함께 복원한다. 진행 기록이 없던 1단계 형식에서만 미완료 판을 취소한다.
 * @example const room = restoreRoom(id, stored);
 */
export const restoreRoom = (id: string, saved: { version: number; state: string; lastActivityAt?: number }): Room => {
  try {
    // 이 문서는 DB에서 서버만 쓸 수 있다. 형식이 다른 배포의 상태를 덮어쓰지 않는다.
    const record: RoomRecord | LegacyRoomRecord = JSON.parse(saved.state);
    if ((record.format !== 1 && record.format !== 2) || !["waiting", "playing", "finished"].includes(record.phase) ||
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
    const game = record.format === 2 ? restoreGame(record.game) : null;
    const roundAccounts = new Map(record.format === 2 ? record.roundAccounts : []);
    if (record.format === 2 && record.game) {
      const players = record.game.players;
      const memberIds = new Set(record.members.map(member => member.participant.id));
      if (record.game.kind !== record.matchGameId || record.roundAccounts.length !== players.length ||
          players.some(({ id }, index) => {
            const [seat, owner] = record.roundAccounts[index];
            return seat !== id || !memberIds.has(id) || (owner !== null && typeof owner !== "string");
          })) throw new Error();
    }
    return {
      id, saved, lastActivityAt: saved.lastActivityAt ?? record.lastActivityAt ?? Date.now(), phase: record.phase, matchNumber: record.matchNumber, matchGameId: record.matchGameId,
      pendingGame: record.pendingGame ?? null, matchHistory: record.matchHistory, targetScore: record.targetScore, finalWinnerIds: record.finalWinnerIds,
      // 방장보다 다른 탭이 먼저 재연결될 수 있다. 명시적으로 떠난 방장의 기존 기한은 연장하지 않는다.
      host, hostReconnectUntil: host ? record.hostReconnectUntil || Date.now() + presenceTimeoutMs : 0,
      participantsBySession, gameRevision: record.gameRevision + (record.format === 1 && record.interruptedRound ? 1 : 0),
      game, previousResult: record.previousResult, liarWordPool: new LiarWordPool(record.drawnWords),
      matchAccounts: new MatchAccounts(record.completedSeats), roundAccounts,
    };
  } catch {
    throw new ServiceUnavailableException("저장된 방 형식을 확인할 수 없어요. 잠시 후 다시 시도해 주세요.");
  }
};
