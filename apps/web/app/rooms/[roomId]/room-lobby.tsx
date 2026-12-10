"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { NicknameForm } from "../../nickname-form";
import { enterRoom, RoomApiError, type Room } from "../../room-api";
import { watchRoom } from "./room-presence";

type LobbyView =
  | { kind: "loading" | "invited" | "checkingJoin" }
  | { kind: "missing"; reason: string }
  | { kind: "member"; room: Room };

// 초대 링크에는 현재 웹 출처와 방 식별자만 사용한다.
const InviteLink = ({ roomId }: { roomId: string }) => {
  const url = new URL(`/rooms/${encodeURIComponent(roomId)}`, window.location.origin).href;
  const [feedback, setFeedback] = useState("");
  const input = useRef<HTMLInputElement>(null);

  // 클립보드 권한이 없는 브라우저에서도 선택한 링크를 직접 복사할 수 있게 한다.
  const copyLink = async () => {
    let copied: boolean;
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch {
      input.current?.focus();
      input.current?.select();
      try {
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      }
    }
    setFeedback(copied ? "초대 링크를 복사했어요." : "선택한 초대 링크를 직접 복사해 주세요.");
  };
  return (
    <section className="invite">
      <label htmlFor="invite-link">초대 링크</label>
      <div className="link-row">
        <input ref={input} id="invite-link" value={url} readOnly onFocus={(event) => event.target.select()} />
        <button type="button" onClick={copyLink}>링크 복사</button>
      </div>
      <p className="feedback" role="status">{feedback}</p>
    </section>
  );
};

// 방을 열거나 재접속할 때 API에서 이 세션이 볼 수 있는 상태를 다시 읽는다.
export const RoomLobby = ({ roomId }: { roomId: string }) => {
  const [view, setView] = useState<LobbyView>({ kind: "loading" });
  const [syncError, setSyncError] = useState("");
  const readingRoom = view.kind !== "invited" && view.kind !== "missing";

  useEffect(() => {
    if (!readingRoom) return;
    return watchRoom(
      roomId,
      (room) => {
        setView({ kind: "member", room });
        setSyncError("");
      },
      (error) => {
        if (error instanceof RoomApiError && error.status === 403) {
          setView({ kind: "invited" });
          setSyncError("");
        } else if (error instanceof RoomApiError && error.status === 404) {
          setView({ kind: "missing", reason: error.message });
          setSyncError("");
        } else {
          setSyncError("방 정보를 갱신할 수 없어요. 연결되면 다시 불러올게요.");
        }
      },
    );
  }, [roomId, readingRoom]);

  // 실패한 입장 요청은 폼에 이유를 표시하고, 사라진 방은 안내 화면으로 보낸다.
  const joinRoom = async (nickname: string) => {
    try {
      const room = await enterRoom(nickname, roomId);
      setView({ kind: "member", room });
    } catch (error) {
      if (error instanceof RoomApiError && error.status === 404) {
        setView({ kind: "missing", reason: error.message });
        return;
      }
      // 입장이 처리된 뒤 응답만 끊어졌을 수 있어 새 요청을 보내기 전에 조회로 확인한다.
      setView({ kind: "checkingJoin" });
      throw error;
    }
  };

  if (view.kind === "missing") {
    return <main className="panel"><h1>방을 찾을 수 없어요</h1>
      <p className="intro" role="alert">{view.reason}</p><Link href="/">첫 화면으로</Link></main>;
  }
  if (view.kind === "invited" || view.kind === "checkingJoin") {
    return <main className="panel"><h1>방에 초대됐어요!</h1>
      <p className="intro">친구들에게 보여 줄 닉네임을 입력해 주세요.</p>
      <NicknameForm actionLabel="입장하기" onSubmit={joinRoom} waiting={view.kind === "checkingJoin"} /></main>;
  }
  if (view.kind !== "member") {
    return <main className="panel"><h1>대기실</h1><p role="status">{syncError || "방을 확인하고 있어요…"}</p></main>;
  }
  const { room } = view;
  return (
    <main className="panel">
      <h1>대기실</h1>
      <p className="intro">초대 링크를 친구에게 보내 함께 모이세요.</p>
      <InviteLink roomId={room.roomId} />
      <section className="members">
        <h2>참가자 <span>{room.participants.length}명</span></h2>
        <ul aria-label="참가자 목록">
          {room.participants.map((participant) => (
            <li key={participant.id}>
              <strong>{participant.nickname}</strong>
              {participant.id === room.viewerId && <small>나</small>}
              {participant.isHost && <span className="host">방장</span>}
            </li>
          ))}
        </ul>
      </section>
      {syncError && <p className="error" role="status">{syncError}</p>}
    </main>
  );
};
