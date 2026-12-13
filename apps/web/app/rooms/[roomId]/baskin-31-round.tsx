import { useState } from "react";
import type { Baskin31Game, Baskin31Result } from "../../baskin-31-api";
import type { Room } from "../../room-api";
import { playerName } from "./player-name";
import { useGameMutation } from "./use-game-mutation";

/**
 * 한 차례에 말하는 숫자를 순서대로 표시한다.
 * @example spokenNumbers(28, 30) // "28, 29, 30"
 */
const spokenNumbers = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index).join(", ");

// 각 참가자가 어느 숫자까지 말했는지 공개된 진행 기록을 보여 준다.
const SpokenHistory = ({ room, moves }: { room: Room; moves: Baskin31Result["moves"] }) => (
  moves.length > 0 && <details className="room-details">
    <summary>말한 숫자 기록</summary>
    <ol className="count-history">{moves.map(move => <li key={move.from}>
      <span>{playerName(room, move.playerId)}</span><strong>{spokenNumbers(move.from, move.to)}</strong>
    </li>)}</ol>
  </details>
);

// 서버가 확정한 패자와 이 판에 참여해 방 점수를 받은 사람을 표시한다.
export const Baskin31RoundResult = ({ room, result }: { room: Room; result: Baskin31Result }) => (
  <section className="round-section number-results">
    <h2>베스킨라빈스31 결과</h2>
    <p><strong>{playerName(room, result.loserId)}</strong> · 31을 말해 패배했어요.</p>
    <ul>{result.players.map(player => <li key={player.id}>
      <strong>{playerName(room, player.id)}</strong>
      <span>{player.id === result.loserId ? "패배 · 0점" : <b>승리 · 방 점수 +1점</b>}</span>
    </li>)}</ul>
    <SpokenHistory room={room} moves={result.moves} />
  </section>
);

// 서버가 지정한 차례에만 마지막 숫자를 기준으로 이어 말하기를 요청한다.
export const Baskin31Round = ({ room, game, isHost, onRoom }: {
  room: Room; game: Baskin31Game; isHost: boolean; onRoom: (room: Room) => void;
}) => {
  const { submit, pending, error } = useGameMutation(room.roomId, room.gameRevision, onRoom);
  const [confirmCancel, setConfirmCancel] = useState(false);
  if (game.stage === "result") return <Baskin31RoundResult room={room} result={game} />;

  const myTurn = game.currentPlayerId === room.viewerId;
  const spectating = !game.players.some(player => player.id === room.viewerId);
  const connected = room.participants.some(player => player.id === game.currentPlayerId);
  const turnName = playerName(room, game.currentPlayerId);
  const nextNumber = game.lastNumber + 1;
  const endpoint = `games/${encodeURIComponent(game.roundId)}/actions`;
  const last = game.moves.at(-1);

  return <div className="round">
    <section className="count-turn">
      <div className="count-turn-header" aria-live="polite">
        <div><span className="game-note">다음 숫자</span><strong className="count-number">{nextNumber}</strong></div>
        <div><h2>{myTurn ? "내 차례" : `${turnName} 차례`}</h2>
          {spectating && <p>관전 중</p>}
          {!connected && <p>재접속을 기다리고 있어요.</p>}
        </div>
      </div>
      {last && <p className="game-note">직전 차례 · {playerName(room, last.playerId)} · {spokenNumbers(last.from, last.to)}</p>}
      {myTurn && <>
        <p>말할 숫자를 고르세요. 31을 말하면 패배해요.</p>
        <div className="count-choices" role="group" aria-label="이어 말할 숫자">
          {[1, 2, 3].filter(count => game.lastNumber + count <= 31).map(count => {
            const to = game.lastNumber + count;
            return <button key={count} type="button" disabled={pending} className={to === 31 ? "count-losing-choice" : undefined}
              onClick={() => void submit(endpoint, { type: "say", expectedLastNumber: game.lastNumber, count })}>
              {spokenNumbers(nextNumber, to)} 말하기{to === 31 && " · 패배"}
            </button>;
          })}
        </div>
      </>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
    <details className="room-details">
      <summary>참가 순서</summary>
      <ol className="clue-list">{game.players.map(player => <li key={player.id}>
        {playerName(room, player.id)}{player.id === game.currentPlayerId && " · 현재 차례"}
      </li>)}</ol>
    </details>
    <SpokenHistory room={room} moves={game.moves} />
    {isHost && (confirmCancel ? <section className="cancel-round">
      <h2>이번 판을 중단할까요?</h2>
      <p>말한 숫자 기록이 사라지고 이번 판의 방 점수는 지급되지 않아요.</p>
      <div className="game-buttons">
        <button type="button" disabled={pending} onClick={() => setConfirmCancel(false)}>계속 진행</button>
        <button type="button" disabled={pending} onClick={() => void submit(endpoint, { type: "cancel" })}>중단 확인</button>
      </div>
    </section> : <button type="button" className="quiet-button" onClick={() => setConfirmCancel(true)}>이번 판 중단</button>)}
  </div>;
};
