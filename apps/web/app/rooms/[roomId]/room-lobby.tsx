"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { NicknameForm } from "../../nickname-form";
import { GameRulesGuide } from "../../game-rules-guide";
import { useAccount } from "../../auth/account-provider";
import { enterRoom, RoomApiError, type Room } from "../../room-api";
import { GamePicker, PendingGame } from "./game-picker";
import { gameOptions } from "./game-options";
import { LiarRound, RoundResult } from "./liar-round";
import { OddBidRound, OddBidStandings } from "./oddbid-round";
import { NunchiNumberRound, NunchiNumberStandings } from "./nunchi-number-round";
import { Baskin31Round, Baskin31RoundResult } from "./baskin-31-round";
import { OneMoreCardRound, OneMoreCardStandings } from "./one-more-card-round";
import { RoomLeaderboard } from "./room-leaderboard";
import { RoomSetup } from "./room-setup";
import { watchRoom } from "./room-presence";

type LobbyView =
  | { kind: "loading" | "invited" | "checkingJoin" }
  | { kind: "missing"; reason: string }
  | { kind: "member"; room: Room };

/**
 * 늦게 도착한 응답이 라운드를 되돌리거나 방에 등록된 순위 명단을 줄이는지 확인한다.
 * @example isOlderRoom(current.room, incoming)
 */
const isOlderRoom = (current: Room, incoming: Room) =>
  current.viewerId === incoming.viewerId && (current.gameRevision > incoming.gameRevision ||
    current.leaderboard.length > incoming.leaderboard.length ||
    (current.phase !== "waiting" && incoming.phase === "waiting") ||
    (current.gameRevision === incoming.gameRevision && current.game && incoming.game &&
      "serverNow" in current.game && "serverNow" in incoming.game && current.game.serverNow > incoming.game.serverNow));

// 새 판을 시작한 뒤에도 직전 게임의 종류에 맞는 공개 결과를 보여 준다.
const PreviousRound = ({ room, last = false }: { room: Room; last?: boolean }) => {
  const result = room.previousResult;
  if (!result) return null;
  let content;
  if (!("kind" in result)) {
    content = <RoundResult previous={!last} result={result} leaderboard={room.leaderboard}
      liarTurnName={`${result.liarNumber}번 ${result.liarNickname}`} />;
  } else {
    switch (result.kind) {
      case "oddbid": content = <OddBidStandings room={room} standings={result.standings} />; break;
      case "nunchi-number": content = <NunchiNumberStandings room={room} result={result} />; break;
      case "baskin-31": content = <Baskin31RoundResult room={room} result={result} />; break;
      case "one-more-card": content = <OneMoreCardStandings room={room} result={result} />; break;
    }
    if (last) return content;
  }
  return <details className="room-details">
    <summary>{last ? "마지막 판 결과" : "지난 판 결과"}</summary>
    {content}
  </details>;
};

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
  const accountId = useAccount()?.id;
  return <LobbyForAccount key={accountId ?? "guest"} roomId={roomId} signedIn={Boolean(accountId)} />;
};

// 계정 전환 시 이전 화면의 개인 기록 안내와 진행 중인 접속 요청을 함께 정리한다.
const LobbyForAccount = ({ roomId, signedIn }: { roomId: string; signedIn: boolean }) => {
  const [view, setView] = useState<LobbyView>({ kind: "loading" });
  const [syncError, setSyncError] = useState("");
  const readingRoom = view.kind !== "invited" && view.kind !== "missing";

  useEffect(() => {
    if (!readingRoom) return;
    return watchRoom(
      roomId,
      (room) => {
        setView((current) => {
          if (current.kind === "member" && isOlderRoom(current.room, room)) return current;
          return { kind: "member", room };
        });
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
  const waiting = room.phase === "waiting";
  const finished = room.phase === "finished";
  const isHost = room.participants.some((participant) => participant.id === room.viewerId && participant.isHost);

  // 요청 도중 접근 권한이나 접속자가 바뀌었으면 이전 응답을 반영하지 않는다.
  const applyGameResponse = (updated: Room) => {
    setView((current) => {
      if (current.kind !== "member" || current.room.viewerId !== updated.viewerId ||
          current.room.roomId !== updated.roomId || isOlderRoom(current.room, updated)) return current;
      return { kind: "member", room: updated };
    });
  };
  const roomInfo = (
    <>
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
    </>
  );
  const { game, previousResult } = room;
  return (
    <main className="panel">
      <div className="panel-heading">
        <h1 aria-live="polite">{finished ? "최종 결과" : waiting ? "대기실" : room.matchGameId ? gameOptions[room.matchGameId].title : "게임 선택"}</h1>
        {waiting && <GameRulesGuide />}
      </div>
      {signedIn && room.historyNotice && <p className="history-notice" role="status">{room.historyNotice}</p>}
      {(!waiting || !isHost) && <p className="room-target">{room.matchNumber}번째 경기 · 목표 점수 <strong>{room.targetScore}점</strong></p>}
      {waiting && <>
        <p className="intro">{isHost ? "초대 링크를 친구에게 보내 함께 모이세요." : "방장이 게임을 시작하기를 기다리고 있어요."}</p>
        <PendingGame room={room} />
        {isHost && <RoomSetup key={room.viewerId} room={room} onRoom={applyGameResponse} />}
        {roomInfo}
      </>}
      {room.phase === "playing" && <>
        {game?.kind === "oddbid" && <OddBidRound key={game.roundId} room={room} game={game} isHost={isHost} onRoom={applyGameResponse} />}
        {game?.kind === "nunchi-number" && <NunchiNumberRound key={game.roundId} room={room} game={game} isHost={isHost} onRoom={applyGameResponse} />}
        {game?.kind === "baskin-31" && <Baskin31Round key={game.roundId} room={room} game={game} isHost={isHost} onRoom={applyGameResponse} />}
        {game?.kind === "one-more-card" && <OneMoreCardRound key={game.roundId} room={room} game={game} isHost={isHost} onRoom={applyGameResponse} />}
        {game?.kind === "liar" && <LiarRound key={`${room.viewerId}-${game.roundId}`} room={room} game={game} isHost={isHost} onRoom={applyGameResponse} />}
        {!game && !room.pendingGame && <p className="intro">{room.matchGameId ? "다음 판을 기다리고 있어요." :
            isHost ? "함께 플레이할 게임을 선택해 주세요." : "방장이 이번 경기의 게임을 선택하고 있어요."}</p>}
        {!game && !room.matchGameId && <PendingGame room={room} />}
        {isHost && (!game || game.stage === "result") &&
          <GamePicker key={`picker-${game?.roundId ?? room.matchNumber}`} room={room} onRoom={applyGameResponse} />}
        {previousResult && previousResult.roundId !== game?.roundId &&
          <PreviousRound key={previousResult.roundId} room={room} />}
        {game ? <details className="room-details"><summary>방 초대 및 접속자</summary>{roomInfo}</details> : roomInfo}
      </>}
      <RoomLeaderboard room={room}>
        {finished && <PendingGame room={room} />}
        {finished && isHost && <GamePicker key={room.matchNumber} room={room} onRoom={applyGameResponse} />}
      </RoomLeaderboard>
      {finished && <>
        <PreviousRound room={room} last />
        <details className="room-details"><summary>방 초대 및 접속자</summary>{roomInfo}</details>
      </>}
      {syncError && <p className="error" role="status">{syncError}</p>}
    </main>
  );
};
