import { useRef, useState, type FormEvent } from "react";
import { maximumGamePlayers } from "../../api-values";
import { parseTargetScore, type GameId, type Room } from "../../room-api";
import { formatPlayerCount, gameOptions } from "./game-options";
import { useGameMutation } from "./use-game-mutation";

// 참가자가 다음 판을 준비할 수 있도록 방장이 공개한 선택을 보여 준다.
export const PendingGame = ({ room }: { room: Room }) => {
  const selection = room.pendingGame;
  return <div aria-live="polite">
    {selection && <section className="pending-game">
      <p>{room.phase === "finished" ? "다음 경기에 선택한 게임" : "선택한 게임"}</p>
      <h2>{gameOptions[selection.gameId].title}</h2>
      <p>{gameOptions[selection.gameId].description}</p>
      <p className="game-note">{formatPlayerCount(gameOptions[selection.gameId])} · 목표 {selection.targetScore}점</p>
    </section>}
  </div>;
};

// 선택 창에서 게임을 공개하고, 방 화면에서 별도의 시작 요청을 보낸다.
export const GamePicker = ({ room, onRoom, startBlocked = false }: {
  room: Room; onRoom: (room: Room) => void; startBlocked?: boolean;
}) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [draftGameId, setDraftGameId] = useState<GameId | null>(null);
  const [draftTarget, setDraftTarget] = useState("");
  const [draftRevision, setDraftRevision] = useState(room.gameRevision);
  const [isSelecting, setIsSelecting] = useState(false);
  const { submit, pending, error } = useGameMutation(room.roomId, room.gameRevision, onRoom);
  const rematch = room.phase === "finished";
  const continuingId = rematch ? null : room.matchGameId;
  const selectedId = continuingId ?? room.pendingGame?.gameId;
  const count = room.participants.length;
  const playersNeeded = selectedId ? Math.max(0, gameOptions[selectedId].minimumPlayers - count) : 0;
  const overCapacity = count > maximumGamePlayers;
  const canStart = selectedId && !startBlocked && !pending && playersNeeded === 0 && !overCapacity;
  const targetScore = rematch ? parseTargetScore(draftTarget) : room.targetScore;
  const staleDraft = draftRevision !== room.gameRevision;

  // 닫은 선택 창을 다시 열면 다른 탭에서도 확인할 수 있는 현재 설정에서 시작한다.
  const openPicker = () => {
    setIsSelecting(true);
    setDraftGameId(room.pendingGame?.gameId ?? null);
    setDraftTarget(String(room.pendingGame?.targetScore ?? room.targetScore));
    setDraftRevision(room.gameRevision);
    dialog.current?.showModal();
  };

  // 참여 인원은 실제 시작 시점에 확인하므로 기다리는 동안에도 게임을 고를 수 있다.
  const publishSelection = async (event: FormEvent) => {
    event.preventDefault();
    if (!draftGameId || targetScore === null || pending || staleDraft) return;
    const updated = await submit("game-selection", {
      gameId: draftGameId, expectedRevision: draftRevision, ...(rematch && { targetScore }),
    });
    if (updated) dialog.current?.close();
  };

  // 시작 버튼은 참가자에게 공개된 게임과 목표 점수로만 판을 연다.
  const startRound = () => {
    if (!canStart) return;
    setIsSelecting(false);
    const selection = { gameId: selectedId, expectedRevision: room.gameRevision };
    if (rematch && room.pendingGame) void submit("matches", { ...selection, targetScore: room.pendingGame.targetScore });
    else void submit("games", selection);
  };

  const title = room.pendingGame ? "게임 변경" : rematch ? "새 게임 선택" : "게임 선택";
  return (
    <>
      <div className="game-buttons">
        {!continuingId && <button ref={opener} type="button" className={selectedId ? undefined : "primary"}
          disabled={pending} onClick={openPicker}>{title}</button>}
        {selectedId && <button type="button" className="primary" disabled={!canStart} onClick={startRound}>
          {continuingId ? "다음 판 시작" : "게임 시작"}
        </button>}
      </div>
      {selectedId && (playersNeeded > 0 || overCapacity) && <p className="game-note" role="status">
        현재 {count}명 접속 중 · {overCapacity ? `${maximumGamePlayers}명까지 시작할 수 있어요.` : `${playersNeeded}명이 더 필요해요.`}
      </p>}
      {error && !isSelecting && <p className="error" role="alert">{error}</p>}
      {!continuingId && <dialog className="game-modal" ref={dialog} aria-labelledby="game-picker-title"
        onClose={() => opener.current?.focus()}>
        <h2 id="game-picker-title">{title}</h2>
        <form onSubmit={publishSelection}>
          <fieldset className="game-options" disabled={pending}>
            <legend>{rematch ? `${room.matchNumber + 1}번째 경기에서 할 게임` : "이번 경기에서 할 게임"}</legend>
            {Object.values(gameOptions).map((game) => (
              <label className="game-option" key={game.id}>
                <input type="radio" name="game" value={game.id} checked={draftGameId === game.id}
                  onChange={() => setDraftGameId(game.id)} required />
                <span><strong>{game.title}</strong><small>{formatPlayerCount(game)}</small><span>{game.description}</span></span>
              </label>
            ))}
          </fieldset>
          {rematch && <div className="match-target">
            <label htmlFor="new-target-score">새 경기 목표 점수</label>
            <input id="new-target-score" inputMode="numeric" autoComplete="off" value={draftTarget} disabled={pending}
              aria-invalid={targetScore === null} aria-describedby="new-target-help" onChange={(event) => setDraftTarget(event.target.value)} />
            <p id="new-target-help" className={targetScore === null ? "error" : "game-note"} role="status">
              {targetScore === null ? "1 이상의 안전한 정수를 입력해 주세요." : "새 경기 점수는 0점부터 시작하고, 방 종합 점수는 이어져요."}
            </p>
          </div>}
          {error && isSelecting && <p className="error" role="alert">{error}</p>}
          {staleDraft && <p className="game-note" role="status">다른 탭에서 설정을 변경했어요. 선택 창을 다시 열어 확인해 주세요.</p>}
          <div className="game-buttons">
            <button type="button" onClick={() => dialog.current?.close()}>닫기</button>
            <button type="submit" className="primary" disabled={!draftGameId || targetScore === null || pending || staleDraft}>
              {pending ? "저장 중…" : "선택 확정"}
            </button>
          </div>
        </form>
      </dialog>}
    </>
  );
};
