import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Room } from "../../room-api";
import { useGameMutation } from "./use-game-mutation";

const games = [
  { id: "liar", title: "단어 라이어", minimumPlayers: 3, description: "한 명씩 힌트를 남기고, 제시어를 모르는 라이어를 투표로 찾아보세요." },
];

// 방장이 이번 판에 진행할 게임을 고르고 실제 접속 인원을 확인한다.
export const GamePicker = ({ room, onRoom }: { room: Room; onRoom: (room: Room) => void }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [selectedId, setSelectedId] = useState("");
  const { submit, pending, error } = useGameMutation(room.roomId, room.gameRevision, onRoom);
  const selected = games.find((game) => game.id === selectedId);
  const count = room.participants.length;
  const canStart = selected !== undefined && count >= selected.minimumPlayers;
  const autoOpen = room.game === null;

  useEffect(() => {
    if (autoOpen && !dialog.current?.open) dialog.current?.showModal();
  }, [autoOpen]);

  // 다이얼로그를 연 뒤 다른 탭에서 시작한 판을 덮어쓰지 않도록 버전을 함께 보낸다.
  const startRound = (event: FormEvent) => {
    event.preventDefault();
    if (canStart) void submit("games", { gameId: selected.id, expectedRevision: room.gameRevision });
  };

  return (
    <>
      <button ref={opener} type="button" className="primary" onClick={() => dialog.current?.showModal()}>
        {room.game ? "다음 게임 선택" : "게임 선택"}
      </button>
      <dialog className="game-modal" ref={dialog} aria-labelledby="game-picker-title" onClose={() => opener.current?.focus()}>
        <h2 id="game-picker-title">게임 선택</h2>
        <form onSubmit={startRound}>
          <fieldset className="game-options" disabled={pending}>
            <legend>이번 판에 할 게임</legend>
            {games.map((game) => (
              <label className="game-option" key={game.id}>
                <input type="radio" name="game" value={game.id} checked={selectedId === game.id}
                  onChange={() => setSelectedId(game.id)} required />
                <span><strong>{game.title}</strong><small>{game.minimumPlayers}명 이상</small><span>{game.description}</span></span>
              </label>
            ))}
          </fieldset>
          <p className="game-note" role="status">현재 {count}명 접속 중
            {selected && !canStart && ` · ${selected.minimumPlayers - count}명이 더 필요해요.`}</p>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="game-buttons">
            <button type="button" onClick={() => dialog.current?.close()}>닫기</button>
            <button type="submit" className="primary" disabled={!canStart || pending}>
              {pending ? "시작 중…" : "선택한 게임 시작"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
};
