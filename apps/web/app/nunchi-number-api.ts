import { isPositiveInteger, isRecord, maximumGamePlayers } from "./api-values";

type NumberGroup = { number: number; playerIds: string[] };
type TurnResult = { turnNumber: number; groups: NumberGroup[]; winnerId: string | null };
export type NunchiNumberResult = {
  kind: "nunchi-number";
  roundId: string;
  players: { id: string; nickname: string }[];
  rounds: TurnResult[];
  standings: { playerId: string; wins: number; awarded: boolean }[];
};
export type NunchiNumberGame = NunchiNumberResult & {
  stage: "choosing" | "revealing" | "result";
  turnNumber: number;
  serverNow: number;
  endsAt: number | null;
  myPick: number | null;
  submittedCount: number;
  groups: NumberGroup[];
};

// 숫자별 명단은 공개된 만큼만, 1번부터 차례로 도착한다.
const isGroups = (value: unknown): value is NumberGroup[] =>
  Array.isArray(value) && value.length <= 6 && value.every((group: unknown, index) =>
    isRecord(group) && group.number === index + 1 && Array.isArray(group.playerIds) &&
    group.playerIds.every((id: unknown) => typeof id === "string"));

// 지난 라운드는 여섯 숫자를 전부 공개한 뒤에만 기록한다.
const isTurnResult = (value: unknown): value is TurnResult =>
  isRecord(value) && isPositiveInteger(value.turnNumber) && value.turnNumber <= 3 &&
  isGroups(value.groups) && value.groups.length === 6 &&
  (value.winnerId === null || typeof value.winnerId === "string");

// 진행 화면과 결과 화면에서 공통으로 사용하는 참가 명단, 공개 기록, 득점을 검사한다.
const isNumberBoard = (value: unknown): value is NunchiNumberResult & Record<string, unknown> =>
  isRecord(value) && value.kind === "nunchi-number" && typeof value.roundId === "string" &&
  Array.isArray(value.players) && value.players.length >= 3 && value.players.length <= maximumGamePlayers &&
  value.players.every((player: unknown) => isRecord(player) &&
    typeof player.id === "string" && typeof player.nickname === "string") &&
  Array.isArray(value.rounds) && value.rounds.every(isTurnResult) &&
  Array.isArray(value.standings) && value.standings.every((row: unknown) =>
    isRecord(row) && typeof row.playerId === "string" && typeof row.awarded === "boolean" &&
    typeof row.wins === "number" && Number.isInteger(row.wins) && row.wins >= 0 && row.wins <= 3);

/**
 * 종료한 세 라운드의 공개 결과와 각 참가자의 최종 득점을 확인한다.
 * @example isNunchiNumberResult(body.previousResult)
 */
export const isNunchiNumberResult = (value: unknown): value is NunchiNumberResult =>
  isNumberBoard(value) && value.rounds.length === 3 && value.standings.length === value.players.length;

/**
 * 비공개 선택, 순차 공개, 최종 결과의 응답을 각 단계에 맞게 확인한다.
 * @example isNunchiNumberGame(body.game)
 */
export const isNunchiNumberGame = (value: unknown): value is NunchiNumberGame => {
  if (!isNumberBoard(value) || !isPositiveInteger(value.turnNumber) ||
      value.turnNumber > 3 || !isPositiveInteger(value.serverNow) ||
      !(value.myPick === null || (isPositiveInteger(value.myPick) && value.myPick <= 6)) ||
      typeof value.submittedCount !== "number" || !Number.isInteger(value.submittedCount) ||
      value.submittedCount < 0 || value.submittedCount > value.players.length || !isGroups(value.groups)) return false;
  if (value.stage === "result") return value.endsAt === null && isNunchiNumberResult(value);
  return value.rounds.length === value.turnNumber - 1 && value.standings.length === 0 && isPositiveInteger(value.endsAt) &&
    (value.stage === "revealing" || (value.stage === "choosing" && value.groups.length === 0));
};
