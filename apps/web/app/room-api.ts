import { withGuestSessionLock } from "./guest-session-lock";

export type Participant = { id: string; nickname: string; isHost: boolean };
export type Room = {
  roomId: string;
  viewerId: string;
  phase: "waiting" | "playing";
  participants: Participant[];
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
      !Array.isArray(body.participants) || !body.participants.every(isParticipant)) {
    throw new Error("방 정보를 읽을 수 없어요. 잠시 후 다시 시도해 주세요.");
  }
  return { roomId: body.roomId, viewerId: body.viewerId, phase: body.phase, participants: body.participants };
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
