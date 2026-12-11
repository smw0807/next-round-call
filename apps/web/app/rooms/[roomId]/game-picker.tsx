import { useEffect, useRef, useState, type FormEvent } from "react";
import { parseTargetScore, type GameId, type Room } from "../../room-api";
import { gameOptions } from "./game-options";
import { useGameMutation } from "./use-game-mutation";

// 첫 판과 새 경기에서는 게임을 고르고, 한 경기를 이어가는 동안은 같은 게임의 다음 판을 연다.
export const GamePicker = ({ room, onRoom }: { room: Room; onRoom: (room: Room) => void }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [selectedId, setSelectedId] = useState<GameId | null>(null);
  const [target, setTarget] = useState(String(room.targetScore));
  const { submit, pending, error } = useGameMutation(room.roomId, room.gameRevision, onRoom);
  const rematch = room.phase === "finished";
  const continuingId = rematch ? null : room.matchGameId;
  const gameId = continuingId ?? selectedId;
  const selected = gameId && gameOptions[gameId];
  const count = room.participants.length;
  const playersNeeded = selected ? Math.max(0, selected.minimumPlayers - count) : 0;
  const overCapacity = selected?.maximumPlayers !== undefined && count > selected.maximumPlayers;
  const targetScore = rematch ? parseTargetScore(target) : room.targetScore;
  const canStart = selected && playersNeeded === 0 && !overCapacity && targetScore !== null && !pending;
  const autoOpen = !rematch && !continuingId;

  useEffect(() => {
    if (autoOpen && !dialog.current?.open) dialog.current?.showModal();
  }, [autoOpen]);

  // 방장이 확인한 상태가 여전히 유효해야 현재 멤버로 경기나 다음 판을 열 수 있다.
  const startRound = (event: FormEvent) => {
    event.preventDefault();
    if (!canStart) return;
    const selection = { gameId, expectedRevision: room.gameRevision };
    if (rematch) void submit("matches", { ...selection, targetScore });
    else void submit("games", selection);
  };

  const availability = <p className="game-note" role="status">현재 {count}명 접속 중
    {playersNeeded > 0 && ` · ${playersNeeded}명이 더 필요해요.`}
    {overCapacity && ` · ${selected.maximumPlayers}명까지 시작할 수 있어요.`}</p>;
  if (continuingId) {
    return (
      <form onSubmit={startRound}>
        <button type="submit" className="primary" disabled={!canStart}>{pending ? "시작 중…" : "다음 판 시작"}</button>
        {(playersNeeded > 0 || overCapacity) && availability}
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    );
  }

  const title = rematch ? "새 게임 선택" : "게임 선택";
  return (
    <>
      <button ref={opener} type="button" className="primary" onClick={() => dialog.current?.showModal()}>{title}</button>
      <dialog className="game-modal" ref={dialog} aria-labelledby="game-picker-title" onClose={() => opener.current?.focus()}>
        <h2 id="game-picker-title">{title}</h2>
        <form onSubmit={startRound}>
          <fieldset className="game-options" disabled={pending}>
            <legend>{rematch ? `${room.matchNumber + 1}번째 경기에서 할 게임` : "이번 경기에서 할 게임"}</legend>
            {Object.values(gameOptions).map((game) => (
              <label className="game-option" key={game.id}>
                <input type="radio" name="game" value={game.id} checked={selectedId === game.id}
                  onChange={() => setSelectedId(game.id)} required />
                <span><strong>{game.title}</strong><small>{game.maximumPlayers ? `${game.minimumPlayers}~${game.maximumPlayers}명` : `${game.minimumPlayers}명 이상`}</small><span>{game.description}</span></span>
              </label>
            ))}
          </fieldset>
          {rematch && <div className="match-target">
            <label htmlFor="new-target-score">새 경기 목표 점수</label>
            <input id="new-target-score" inputMode="numeric" autoComplete="off" value={target} disabled={pending}
              aria-invalid={targetScore === null} aria-describedby="new-target-help" onChange={(event) => setTarget(event.target.value)} />
            <p id="new-target-help" className={targetScore === null ? "error" : "game-note"} role="status">
              {targetScore === null ? "1 이상의 안전한 정수를 입력해 주세요." : "새 경기 점수는 0점부터 시작하고, 방 종합 점수는 이어져요."}
            </p>
          </div>}
          {availability}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="game-buttons">
            <button type="button" onClick={() => dialog.current?.close()}>닫기</button>
            <button type="submit" className="primary" disabled={!canStart}>{pending ? "시작 중…" : "선택한 게임 시작"}</button>
          </div>
        </form>
      </dialog>
    </>
  );
};
