import { isPositiveInteger, isRecord } from "./api-values";

type AuctionItem = {
  id: string; name: string; subtitle: string; category: string; value: number;
};
type Mission = { title: string; description: string; bonus: number; targetItem?: string };
type Bidder = { id: string; nickname: string; coins: number };
type LotResult = { lotNumber: number; item: AuctionItem; winnerId: string | null; price: number };
type Standing = {
  playerId: string; nickname: string; rank: number; coins: number; itemScore: number;
  mission: Mission; missionScore: number; total: number;
};
export type OddBidResult = { kind: "oddbid"; roundId: string; standings: Standing[] };
export type OddBidGame = OddBidResult & {
  stage: "auction" | "reveal" | "result";
  lotNumber: number;
  auctionId: string | null;
  endsAt: number | null;
  serverNow: number;
  item: AuctionItem;
  highestBid: number;
  highestBidderId: string | null;
  bidHistory: { playerId: string; amount: number }[];
  players: Bidder[];
  myMission: Mission | null;
  lotResults: LotResult[];
};

/**
 * 입찰 금액, 잔액, 획득한 점수는 0을 포함하는 정수다.
 * @example isAmount(game.highestBid)
 */
const isAmount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

// 화면에 표시할 출품 정보와 이미지 식별자를 검사한다.
const isItem = (value: unknown): value is AuctionItem =>
  isRecord(value) && typeof value.id === "string" && /^[a-z0-9-]+$/u.test(value.id) &&
  typeof value.name === "string" && typeof value.subtitle === "string" &&
  typeof value.category === "string" && isAmount(value.value);

// 본인 임무와 종료 후 공개되는 임무는 같은 형식이다.
const isMission = (value: unknown): value is Mission =>
  isRecord(value) && typeof value.title === "string" && typeof value.description === "string" &&
  isAmount(value.bonus) && (value.targetItem === undefined || typeof value.targetItem === "string");

// 경매 도중 볼 수 있는 참가자 정보에는 잔액이 들어간다.
const isBidder = (value: unknown): value is Bidder =>
  isRecord(value) && typeof value.id === "string" && typeof value.nickname === "string" && isAmount(value.coins);

// 낙찰자 없이 마감된 물건도 결과 목록에 포함한다.
const isLotResult = (value: unknown): value is LotResult =>
  isRecord(value) && isPositiveInteger(value.lotNumber) && isItem(value.item) &&
  (value.winnerId === null || typeof value.winnerId === "string") && isAmount(value.price);

// 최종 순위의 합산 근거와 공개 임무를 확인한다.
const isStanding = (value: unknown): value is Standing =>
  isRecord(value) && typeof value.playerId === "string" && typeof value.nickname === "string" &&
  isPositiveInteger(value.rank) && isAmount(value.coins) && isAmount(value.itemScore) &&
  isMission(value.mission) && isAmount(value.missionScore) && isAmount(value.total);

/**
 * 현재 판 또는 지난 판의 경매 결과를 화면에 표시할 수 있는지 확인한다.
 * @example isOddBidResult(body.previousResult)
 */
export const isOddBidResult = (value: unknown): value is OddBidResult =>
  isRecord(value) && value.kind === "oddbid" && typeof value.roundId === "string" &&
  Array.isArray(value.standings) && value.standings.length > 0 && value.standings.every(isStanding);

/**
 * 진행 중에는 본인 전용 임무와 공개 경매 상태만 사용하고, 종료 후에는 순위를 읽는다.
 * @example isOddBidGame(body.game)
 */
export const isOddBidGame = (value: unknown): value is OddBidGame =>
  isRecord(value) && value.kind === "oddbid" && typeof value.roundId === "string" &&
  (value.stage === "auction" || value.stage === "reveal" || value.stage === "result") &&
  isPositiveInteger(value.lotNumber) && value.lotNumber <= 5 && isPositiveInteger(value.serverNow) &&
  (value.stage === "result" ? value.endsAt === null && value.auctionId === null :
    isPositiveInteger(value.endsAt) && typeof value.auctionId === "string") &&
  isItem(value.item) && isAmount(value.highestBid) &&
  (value.highestBidderId === null || typeof value.highestBidderId === "string") &&
  Array.isArray(value.bidHistory) && value.bidHistory.every((bid: unknown) =>
    isRecord(bid) && typeof bid.playerId === "string" && isPositiveInteger(bid.amount)) &&
  Array.isArray(value.players) && value.players.every(isBidder) &&
  (value.myMission === null || isMission(value.myMission)) &&
  Array.isArray(value.lotResults) && value.lotResults.every(isLotResult) &&
  (value.stage === "result" ? isOddBidResult(value) : Array.isArray(value.standings) && value.standings.length === 0);
