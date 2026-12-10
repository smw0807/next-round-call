import { withGuestSessionLock } from "./guest-session-lock";

export type Participant = { id: string; nickname: string; isHost: boolean };
type LeaderboardEntry = { id: string; nickname: string; memberNumber: number; score: number; rank: number };
export type LiarOutcome = {
  winner: "citizens" | "liar";
  reason: "tie" | "wrongSuspect" | "correctGuess" | "wrongGuess";
  word: string;
  guess: string | null;
};
export type LiarResult = LiarOutcome & { liarId: string };
type PreviousResult = LiarResult & { roundId: string; liarNickname: string; liarNumber: number };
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
  phase: "waiting" | "playing";
  participants: Participant[];
  leaderboard: LeaderboardEntry[];
  gameRevision: number;
  game: LiarGame | null;
  previousResult: PreviousResult | null;
};

export class RoomApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/**
 * 서버 응답의 속성을 읽기 전에 객체인지 확인한다.
 * @example isRecord({ nickname: "다람쥐" })
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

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
  typeof value.memberNumber === "number" && Number.isSafeInteger(value.memberNumber) && value.memberNumber > 0 &&
  typeof value.score === "number" && Number.isSafeInteger(value.score) && value.score >= 0 &&
  typeof value.rank === "number" && Number.isSafeInteger(value.rank) && value.rank > 0;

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
 * @example isPreviousResult(snapshot.previousResult)
 */
const isPreviousResult = (value: unknown): value is PreviousResult =>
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
  const body = await request(path, options);
  if (!isRecord(body) || typeof body.roomId !== "string" || typeof body.viewerId !== "string" ||
      (body.phase !== "waiting" && body.phase !== "playing") ||
      !Array.isArray(body.participants) || !body.participants.every(isParticipant) ||
      !Array.isArray(body.leaderboard) || !body.leaderboard.every(isLeaderboardEntry) ||
      typeof body.gameRevision !== "number" || !Number.isSafeInteger(body.gameRevision) || body.gameRevision < 0 ||
      (body.game !== null && !isLiarGame(body.game)) ||
      (body.previousResult !== null && !isPreviousResult(body.previousResult))) {
    throw new Error("방 정보를 읽을 수 없어요. 잠시 후 다시 시도해 주세요.");
  }
  return {
    roomId: body.roomId, viewerId: body.viewerId, phase: body.phase,
    participants: body.participants, leaderboard: body.leaderboard, gameRevision: body.gameRevision, game: body.game,
    previousResult: body.previousResult,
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
