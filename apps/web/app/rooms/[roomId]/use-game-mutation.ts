import { useRef, useState } from "react";
import { requestRoom, RoomApiError, type Room } from "../../room-api";

/**
 * 게임 명령의 중복 제출을 막고, 다른 탭이 먼저 행동하면 현재 세션의 상태를 다시 읽는다.
 * @example const { submit, pending, error } = useGameMutation(room.roomId, room.gameRevision, onRoom);
 */
export const useGameMutation = (roomId: string, revision: number, onRoom: (room: Room) => void) => {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ revision: number; message: string } | null>(null);
  const path = `/api/rooms/${encodeURIComponent(roomId)}`;

  // 각 명령의 결과는 폴링과 같은 방식으로 방 화면에 반영한다.
  const submit = async (endpoint: string, body: object) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFailure(null);
    try {
      const updated = await requestRoom(`${path}/${endpoint}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      onRoom(updated);
      return updated;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "요청을 처리하지 못했어요. 다시 시도해 주세요.";
      setFailure({ revision, message });
      if (cause instanceof RoomApiError && cause.status === 409) {
        // 연결까지 끊겼다면 기존 접속 폴링이 복구 후 다시 조회한다.
        await requestRoom(path, {}).then(onRoom).catch(() => {});
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  // 응답만 유실되고 폴링에서 이미 진행을 확인한 행동의 오류를 남겨 두지 않는다.
  return { submit, pending, error: failure?.revision === revision ? failure.message : "" };
};
