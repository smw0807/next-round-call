import { requestRoom, RoomApiError, type Room } from "../../room-api";

/**
 * 이 대기실 탭의 접속을 등록하고 서버에서 받은 참가자 목록을 전달한다.
 * @example const stop = watchRoom(roomId, showRoom, showError);
 */
export const watchRoom = (roomId: string, onRoom: (room: Room) => void, onError: (error: unknown) => void) => {
  const path = `/api/rooms/${encodeURIComponent(roomId)}`;
  let stopConnection: (() => void) | undefined;

  // 뒤로 가기로 문서가 복원되면 종료된 연결의 늦은 요청과 구분할 새 ID를 쓴다.
  const connect = () => {
    if (stopConnection) return;
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const connectionId = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const body = JSON.stringify({ connectionId });
    const headers = { "Content-Type": "application/json" };
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    let pollDelay = 2000;
    let timer: number | undefined;
    let shouldNotifyLeave = true;

    // 한 연결에서 폴링을 겹치지 않게 하고, 종료된 연결의 응답은 화면에 반영하지 않는다.
    const refresh = async () => {
      if (pending || signal.aborted) return;
      window.clearTimeout(timer);
      pending = true;
      try {
        const room = await requestRoom(`${path}/presence`, { method: "POST", headers, body, signal });
        // 마감이나 짧은 차례가 있는 판은 숫자 공개와 다음 차례를 자주 확인한다.
        const game = room.game;
        pollDelay = room.phase === "playing" && game && game.stage !== "result" &&
          ("endsAt" in game || game.kind === "baskin-31" || game.kind === "one-more-card") ? 750 : 2000;
        if (!signal.aborted) onRoom(room);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof RoomApiError && (error.status === 403 || error.status === 404)) {
          shouldNotifyLeave = false;
        }
        onError(error);
      } finally {
        pending = false;
        if (!signal.aborted) timer = window.setTimeout(refresh, pollDelay);
      }
    };

    // 백그라운드 탭의 타이머가 지연됐으면 화면으로 돌아올 때 바로 갱신한다.
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    stopConnection = () => {
      stopConnection = undefined;
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      if (shouldNotifyLeave) {
        // 탭이 닫힌 뒤에도 전송을 계속한다. 전달되지 않으면 서버의 접속 기한이 만료된다.
        void fetch(`${path}/leave`, { method: "POST", headers, body, keepalive: true }).catch(() => {});
      }
    };
    void refresh();
  };

  const disconnect = () => stopConnection?.();
  window.addEventListener("pagehide", disconnect);
  window.addEventListener("pageshow", connect);
  connect();
  return () => {
    window.removeEventListener("pagehide", disconnect);
    window.removeEventListener("pageshow", connect);
    disconnect();
  };
};
