export const maximumGamePlayers = 10;

/**
 * 서버 응답의 속성을 읽기 전에 객체인지 확인한다.
 * @example isRecord({ nickname: "다람쥐" })
 */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * 경기 번호와 목표 점수에 사용할 수 있는 정수인지 확인한다.
 * @example isPositiveInteger(body.targetScore)
 */
export const isPositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
