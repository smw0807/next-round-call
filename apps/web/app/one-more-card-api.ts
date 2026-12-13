import { isPositiveInteger, isRecord, maximumGamePlayers } from "./api-values";

export type ExpeditionCard = { type: "gems"; amount: number } | { type: "trap"; trap: "snake" | "rock" | "fire" };
type Choice = "leave" | "continue";
type GemScore = { playerId: string; gems: number };
type Expedition = { number: number; cards: ExpeditionCard[]; endReason: "returned" | "trap"; gains: GemScore[] };
type Explorer = { playerId: string; banked: number; carrying: number; exploring: boolean };
export type OneMoreCardResult = {
  kind: "one-more-card";
  roundId: string;
  players: { id: string; nickname: string }[];
  expeditions: Expedition[];
  standings: (GemScore & { awarded: boolean })[];
};
export type OneMoreCardGame = OneMoreCardResult & {
  stage: "choosing" | "result";
  expeditionNumber: number;
  cards: ExpeditionCard[];
  explorers: Explorer[];
  submittedCount: number;
  myChoice: Choice | null;
};

// 보석 수와 제출 인원에 사용할 0 이상의 정수를 확인한다.
const isCount = (value: unknown): value is number => value === 0 || isPositiveInteger(value);

// 서버가 공개한 보석 또는 함정 카드인지 확인한다.
const isCard = (value: unknown): value is ExpeditionCard => isRecord(value) &&
  ((value.type === "gems" && isPositiveInteger(value.amount)) ||
   (value.type === "trap" && (value.trap === "snake" || value.trap === "rock" || value.trap === "fire")));

// 탐험별 획득량과 최종 순위에서 사용하는 참가자별 보석 수를 확인한다.
const isGemScore = (value: unknown): value is GemScore =>
  isRecord(value) && typeof value.playerId === "string" && isCount(value.gems);

// 완료된 탐험은 첫 보석부터 마지막 공개 카드까지 진행 순서대로 기록한다.
const isExpedition = (value: unknown, index: number): value is Expedition =>
  isRecord(value) && value.number === index + 1 && (value.endReason === "returned" || value.endReason === "trap") &&
  Array.isArray(value.cards) && value.cards.length > 0 && value.cards.every(isCard) &&
  Array.isArray(value.gains) && value.gains.every(isGemScore);

// 진행 화면과 지난 판 결과에서 공통으로 사용할 공개 기록을 확인한다.
const isBoard = (value: unknown): value is OneMoreCardResult & Record<string, unknown> =>
  isRecord(value) && value.kind === "one-more-card" && typeof value.roundId === "string" &&
  Array.isArray(value.players) && value.players.length >= 2 && value.players.length <= maximumGamePlayers &&
  value.players.every((player: unknown) => isRecord(player) && typeof player.id === "string" && typeof player.nickname === "string") &&
  Array.isArray(value.expeditions) && value.expeditions.length <= 3 && value.expeditions.every(isExpedition) &&
  Array.isArray(value.standings) && value.standings.every((row: unknown) =>
    isRecord(row) && typeof row.awarded === "boolean" && isGemScore(row));

/**
 * 세 번의 탐험을 마친 판에서 서버가 확정한 참가자별 순위를 확인한다.
 * @example isOneMoreCardResult(body.previousResult)
 */
export const isOneMoreCardResult = (value: unknown): value is OneMoreCardResult =>
  isBoard(value) && value.expeditions.length === 3 && value.standings.length === value.players.length;

/**
 * 현재 탐험과 세션에만 보이는 선택을 화면에 반영하기 전에 검사한다.
 * @example isOneMoreCardGame(body.game)
 */
export const isOneMoreCardGame = (value: unknown): value is OneMoreCardGame => {
  if (!isBoard(value) || !isPositiveInteger(value.expeditionNumber) || value.expeditionNumber > 3 ||
      !Array.isArray(value.cards) || !value.cards.every(isCard) ||
      !Array.isArray(value.explorers) || value.explorers.length !== value.players.length ||
      !value.explorers.every((row: unknown) => isRecord(row) && typeof row.playerId === "string" &&
        isCount(row.banked) && isCount(row.carrying) && typeof row.exploring === "boolean") ||
      !isCount(value.submittedCount) || value.submittedCount > value.players.length ||
      !(value.myChoice === null || value.myChoice === "leave" || value.myChoice === "continue")) return false;
  if (value.stage === "result") return isOneMoreCardResult(value);
  return value.stage === "choosing" && value.cards.length > 0 && value.standings.length === 0 &&
    value.expeditions.length === value.expeditionNumber - 1;
};
