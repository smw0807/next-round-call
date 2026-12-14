import { withGuestSessionLock } from "./guest-session-lock";
import { getAuthClient } from "./auth/client";
import { isPositiveInteger, isRecord } from "./api-values";
import { isOddBidGame, isOddBidResult, type OddBidGame, type OddBidResult } from "./oddbid-api";
import { isNunchiNumberGame, isNunchiNumberResult, type NunchiNumberGame, type NunchiNumberResult } from "./nunchi-number-api";
import { isBaskin31Game, isBaskin31Result, type Baskin31Game, type Baskin31Result } from "./baskin-31-api";
import { isOneMoreCardGame, isOneMoreCardResult, type OneMoreCardGame, type OneMoreCardResult } from "./one-more-card-api";

export type Participant = { id: string; nickname: string; isHost: boolean };
export type GameId = "liar" | "oddbid" | "nunchi-number" | "baskin-31" | "one-more-card";
type LeaderboardEntry = { id: string; nickname: string; memberNumber: number; score: number; rank: number };
type MatchResult = {
  matchNumber: number;
  gameId: GameId;
  targetScore: number;
  winnerIds: string[];
  leaderboard: LeaderboardEntry[];
};
export type LiarOutcome = {
  winner: "citizens" | "liar";
  reason: "tie" | "wrongSuspect" | "correctGuess" | "wrongGuess";
  word: string;
  guess: string | null;
};
export type LiarResult = LiarOutcome & { liarId: string };
type PreviousLiarResult = LiarResult & { roundId: string; liarNickname: string; liarNumber: number };
export type LiarGame = {
  kind: "liar";
  roundId: string;
  stage: "clues" | "vote" | "guess" | "result";
  players: { id: string; nickname: string }[];
  category: string;
  role: "civilian" | "liar" | "spectator";
  word: string | null;
  clues: { playerId: string; text: string }[];
  turnId: string | null;
  votesCast: number;
  myVote: string | null;
  result: LiarResult | null;
};
export type Room = {
  roomId: string;
  viewerId: string;
  phase: "waiting" | "playing" | "finished";
  matchNumber: number;
  matchGameId: GameId | null;
  pendingGame: { gameId: GameId; targetScore: number } | null;
  matchLeaderboard: LeaderboardEntry[];
  matchHistory: MatchResult[];
  targetScore: number;
  finalWinnerIds: string[];
  participants: Participant[];
  leaderboard: LeaderboardEntry[];
  gameRevision: number;
  game: LiarGame | OddBidGame | NunchiNumberGame | Baskin31Game | OneMoreCardGame | null;
  previousResult: PreviousLiarResult | OddBidResult | NunchiNumberResult | Baskin31Result | OneMoreCardResult | null;
  historyNotice: string | null;
};

export class RoomApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/**
 * 목표 입력란에 적은 십진 정수를 서버가 받을 점수로 변환한다.
 * @example parseTargetScore("5") // 5
 */
export const parseTargetScore = (input: string): number | null => {
  const score = Number(input);
  return /^\d+$/u.test(input) && isPositiveInteger(score) ? score : null;
};

/**
 * 응답에 표시 가능한 참가자 정보가 있는지 확인한다.
 * @example participants.every(isParticipant)
 */
const isParticipant = (value: unknown): value is Participant =>
  isRecord(value) && typeof value.id === "string" &&
  typeof value.nickname === "string" && typeof value.isHost === "boolean";

/**
 * 방 순위에 표시할 참가자 번호, 누적 점수와 순위가 유효한 정수인지 확인한다.
 * @example entries.every(isLeaderboardEntry)
 */
const isLeaderboardEntry = (value: unknown): value is LeaderboardEntry =>
  isRecord(value) && typeof value.id === "string" && typeof value.nickname === "string" &&
  isPositiveInteger(value.memberNumber) &&
  typeof value.score === "number" && Number.isSafeInteger(value.score) && value.score >= 0 &&
  isPositiveInteger(value.rank);

/**
 * 경기별·종합 순위표에 같은 형식의 점수 항목을 받는다.
 * @example isLeaderboard(body.matchLeaderboard)
 */
const isLeaderboard = (value: unknown): value is LeaderboardEntry[] =>
  Array.isArray(value) && value.every(isLeaderboardEntry);

/**
 * 현재 클라이언트에서 선택하고 경기 기록으로 표시할 수 있는 게임인지 확인한다.
 * @example isGameId(result.gameId)
 */
const isGameId = (value: unknown): value is GameId =>
  value === "liar" || value === "oddbid" || value === "nunchi-number" || value === "baskin-31" || value === "one-more-card";

/**
 * 참가자에게 공개된 다음 경기의 게임과 목표 점수를 확인한다.
 * @example isPendingGame(body.pendingGame)
 */
const isPendingGame = (value: unknown): value is Room["pendingGame"] =>
  value === null || (isRecord(value) && isGameId(value.gameId) && isPositiveInteger(value.targetScore));

/**
 * 종료된 방의 승자 ID가 순위표의 참가자와 모두 연결되는지 확인한다.
 * @example isFinalWinnerList(body.finalWinnerIds, body.phase, body.leaderboard)
 */
const isFinalWinnerList = (ids: unknown, phase: Room["phase"], leaderboard: LeaderboardEntry[]): ids is string[] => {
  if (!Array.isArray(ids) || !ids.every((id: unknown) => typeof id === "string")) return false;
  if (phase !== "finished") return ids.length === 0;
  const winners = new Set(ids);
  return winners.size > 0 && winners.size === ids.length &&
    leaderboard.filter((entry) => winners.has(entry.id)).length === winners.size;
};

/**
 * 기록에 담긴 승자가 해당 경기를 마칠 때 확정된 순위표에 있는지 확인한다.
 * @example body.matchHistory.every(isMatchResult)
 */
const isMatchResult = (value: unknown): value is MatchResult =>
  isRecord(value) && isPositiveInteger(value.matchNumber) && isGameId(value.gameId) &&
  isPositiveInteger(value.targetScore) && isLeaderboard(value.leaderboard) &&
  isFinalWinnerList(value.winnerIds, "finished", value.leaderboard);

/**
 * 종료된 라운드의 공개 결과에 필요한 항목을 확인한다.
 * @example isLiarOutcome(snapshot.result)
 */
const isLiarOutcome = (value: unknown): value is LiarOutcome =>
  isRecord(value) && (value.winner === "citizens" || value.winner === "liar") &&
  (value.reason === "tie" || value.reason === "wrongSuspect" ||
    value.reason === "correctGuess" || value.reason === "wrongGuess") &&
  typeof value.word === "string" &&
  (value.guess === null || typeof value.guess === "string");

/**
 * 현재 판의 라이어를 참가자 목록에서 식별할 수 있는지 확인한다.
 * @example isLiarResult(snapshot.game.result)
 */
const isLiarResult = (value: unknown): value is LiarResult =>
  isRecord(value) && typeof value.liarId === "string" && isLiarOutcome(value);

/**
 * 참가자 목록이 달라진 뒤에도 지난 판의 결과를 표시할 수 있는지 확인한다.
 * @example isPreviousLiarResult(snapshot.previousResult)
 */
const isPreviousLiarResult = (value: unknown): value is PreviousLiarResult =>
  isRecord(value) && typeof value.roundId === "string" &&
  typeof value.liarNickname === "string" && typeof value.liarNumber === "number" &&
  Number.isSafeInteger(value.liarNumber) && value.liarNumber > 0 && isLiarResult(value);

/**
 * 세션별 라이어 게임 응답을 확인한 뒤 화면에 전달한다.
 * @example isLiarGame(snapshot.game)
 */
const isLiarGame = (value: unknown): value is LiarGame =>
  isRecord(value) && value.kind === "liar" && typeof value.roundId === "string" &&
  (value.stage === "clues" || value.stage === "vote" || value.stage === "guess" || value.stage === "result") &&
  Array.isArray(value.players) && value.players.every((player: unknown) =>
    isRecord(player) && typeof player.id === "string" && typeof player.nickname === "string") &&
  typeof value.category === "string" &&
  (value.role === "civilian" || value.role === "liar" || value.role === "spectator") &&
  (value.role === "civilian" ? typeof value.word === "string" : value.word === null) &&
  Array.isArray(value.clues) && value.clues.every((clue: unknown) =>
    isRecord(clue) && typeof clue.playerId === "string" && typeof clue.text === "string") &&
  (value.turnId === null || typeof value.turnId === "string") &&
  typeof value.votesCast === "number" && Number.isSafeInteger(value.votesCast) && value.votesCast >= 0 &&
  (value.myVote === null || typeof value.myVote === "string") &&
  (value.stage === "result" ? isLiarResult(value.result) : value.result === null);

/**
 * 같은 출처의 API를 호출하고 서버가 알려 준 실패 이유를 보존한다.
 * @example await request("/api/guest-session", { method: "POST" })
 */
const request = async (path: string, options: RequestInit) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  // 헤더나 본문이 멈춰도 15초 접속 기한 전에 다시 폴링하거나 세션 잠금을 넘길 수 있다.
  const timeout = window.setTimeout(abort, 8000);
  try {
    const response = await fetch(path, { ...options, signal: controller.signal, cache: "no-store" });
    const body: unknown = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const message = isRecord(body) && typeof body.message === "string"
        ? body.message
        : "요청을 처리할 수 없어요. 잠시 후 다시 시도해 주세요.";
      throw new RoomApiError(response.status, message);
    }
    return body;
  } catch (error) {
    if (error instanceof RoomApiError) throw error;
    throw new Error("서버에 연결할 수 없어요. 연결 상태를 확인해 주세요.");
  } finally {
    window.clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
  }
};

/**
 * 방의 현재 상태를 검증한 뒤 반환한다.
 * @example await requestRoom("/api/rooms/" + roomId, { signal })
 */
export const requestRoom = async (path: string, options: RequestInit): Promise<Room> => {
  const headers = new Headers(options.headers);
  const auth = await getAuthClient()?.auth.getSession();
  if (auth?.data.session) headers.set("Authorization", `Bearer ${auth.data.session.access_token}`);
  const body = await request(path, { ...options, headers });
  if (!isRecord(body) || typeof body.roomId !== "string" || typeof body.viewerId !== "string" ||
      (body.phase !== "waiting" && body.phase !== "playing" && body.phase !== "finished") ||
      !isPositiveInteger(body.targetScore) || !isPositiveInteger(body.matchNumber) || !isPendingGame(body.pendingGame) ||
      (body.matchGameId !== null && !isGameId(body.matchGameId)) ||
      !Array.isArray(body.participants) || !body.participants.every(isParticipant) ||
      !isLeaderboard(body.leaderboard) || !isLeaderboard(body.matchLeaderboard) ||
      !isFinalWinnerList(body.finalWinnerIds, body.phase, body.matchLeaderboard) ||
      !Array.isArray(body.matchHistory) || !body.matchHistory.every(isMatchResult) ||
      typeof body.gameRevision !== "number" || !Number.isSafeInteger(body.gameRevision) || body.gameRevision < 0 ||
      (body.game !== null && !isLiarGame(body.game) && !isOddBidGame(body.game) &&
        !isNunchiNumberGame(body.game) && !isBaskin31Game(body.game) && !isOneMoreCardGame(body.game)) ||
      (body.historyNotice != null && typeof body.historyNotice !== "string") ||
      (body.previousResult !== null && !isPreviousLiarResult(body.previousResult) &&
        !isOddBidResult(body.previousResult) && !isNunchiNumberResult(body.previousResult) &&
        !isBaskin31Result(body.previousResult) && !isOneMoreCardResult(body.previousResult))) {
    throw new Error("방 정보를 읽을 수 없어요. 잠시 후 다시 시도해 주세요.");
  }
  return {
    roomId: body.roomId, viewerId: body.viewerId, phase: body.phase,
    targetScore: body.targetScore, finalWinnerIds: body.finalWinnerIds,
    matchNumber: body.matchNumber, matchGameId: body.matchGameId, pendingGame: body.pendingGame,
    matchLeaderboard: body.matchLeaderboard, matchHistory: body.matchHistory,
    participants: body.participants, leaderboard: body.leaderboard, gameRevision: body.gameRevision, game: body.game,
    previousResult: body.previousResult,
    historyNotice: body.historyNotice ?? null,
  };
};

/**
 * 게스트 쿠키를 먼저 확정한 뒤 해당 세션으로 방을 만들거나 입장한다.
 * @example await enterRoom("다람쥐", roomId)
 */
export const enterRoom = async (nickname: string, roomId?: string) => {
  await withGuestSessionLock(() => request("/api/guest-session", { method: "POST" }));
  const path = roomId === undefined ? "/api/rooms" : `/api/rooms/${encodeURIComponent(roomId)}/join`;
  return requestRoom(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nickname }),
  });
};
