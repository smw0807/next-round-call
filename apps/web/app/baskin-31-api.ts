import { isPositiveInteger, isRecord } from "./api-values";

type SpokenTurn = { playerId: string; from: number; to: number };
type Baskin31Board = {
  kind: "baskin-31";
  roundId: string;
  players: { id: string; nickname: string }[];
  moves: SpokenTurn[];
};
export type Baskin31Result = Baskin31Board & { loserId: string };
export type Baskin31Game =
  | (Baskin31Board & { stage: "counting"; lastNumber: number; currentPlayerId: string; loserId: null })
  | (Baskin31Result & { stage: "result"; lastNumber: 31; currentPlayerId: null });

// 한 차례에서 말한 숫자는 1~31 사이에 있고 세 개를 넘지 않는다.
const isSpokenTurn = (value: unknown): value is SpokenTurn =>
  isRecord(value) && typeof value.playerId === "string" && isPositiveInteger(value.from) &&
  isPositiveInteger(value.to) && value.from <= value.to && value.to <= 31 && value.to - value.from < 3;

// 화면에 표시할 명단과 기록을 검사하고, 숫자가 차례대로 이어지는지 확인한다.
const isBoard = (value: unknown): value is Baskin31Board & Record<string, unknown> => {
  if (!isRecord(value) || value.kind !== "baskin-31" || typeof value.roundId !== "string") return false;
  const { players, moves } = value;
  return Array.isArray(players) && players.length >= 2 && players.every((player: unknown) =>
    isRecord(player) && typeof player.id === "string" && typeof player.nickname === "string") &&
    Array.isArray(moves) && moves.length <= 31 && moves.every(isSpokenTurn) &&
    moves.every((move, i) => move.from === (i === 0 ? 1 : moves[i - 1].to + 1) &&
      move.playerId === players[i % players.length].id);
};

/**
 * 지난 판의 마지막 숫자와 패자가 마지막 차례의 기록과 일치하는지 확인한다.
 * @example isBaskin31Result(body.previousResult)
 */
export const isBaskin31Result = (value: unknown): value is Baskin31Result => {
  if (!isBoard(value)) return false;
  const last = value.moves.at(-1);
  return last?.to === 31 && value.loserId === last.playerId;
};

/**
 * 현재 차례 또는 확정된 패자와 함께 표시할 방 응답을 검증한다.
 * @example isBaskin31Game(body.game)
 */
export const isBaskin31Game = (value: unknown): value is Baskin31Game => {
  if (!isBoard(value)) return false;
  const last = value.moves.at(-1);
  if (value.lastNumber !== (last?.to ?? 0)) return false;
  if (value.stage === "result") return last?.to === 31 && value.loserId === last.playerId && value.currentPlayerId === null;
  return value.stage === "counting" && value.lastNumber < 31 && value.loserId === null &&
    value.currentPlayerId === value.players[value.moves.length % value.players.length].id;
};
