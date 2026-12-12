import { useState } from "react";
import type { NunchiNumberGame, NunchiNumberResult } from "../../nunchi-number-api";
import type { Room } from "../../room-api";
import { playerName } from "./player-name";
import { useGameMutation } from "./use-game-mutation";
import { useSecondsLeft } from "./use-seconds-left";

const numbers = [1, 2, 3, 4, 5, 6];

// 서버가 공개한 숫자에만 이름을 붙이고, 모든 숫자가 열린 뒤에 기권자를 표시한다.
const RevealedNumbers = ({ groups, players, room }: {
  groups: NunchiNumberGame["groups"]; players: NunchiNumberGame["players"]; room: Room;
}) => {
  const firstSingle = groups.find(group => group.playerIds.length === 1);
  const skipped = groups.length === numbers.length
    ? players.filter(player => !groups.some(group => group.playerIds.includes(player.id))) : [];

  return <>
    <ol className="number-reveals" aria-label="숫자별 선택 공개" aria-live="polite">
      {numbers.map(number => {
        const group = groups.find(row => row.number === number);
        const won = number === firstSingle?.number;
        return <li key={number} className={group ? (won ? "winning-number" : undefined) : "hidden-number"}>
          <strong className="number-face">{number}</strong>
          <span>{group ? group.playerIds.map(id => playerName(room, id)).join(", ") || "선택 없음" : "공개 대기"}</span>
          {won && <strong>승리</strong>}
          {group && group.playerIds.length > 1 && <small>겹침</small>}
        </li>;
      })}
    </ol>
    {skipped.length > 0 && <p className="game-note">기권 · {skipped.map(player => playerName(room, player.id)).join(", ")}</p>}
    {groups.length === numbers.length && !firstSingle && <p role="status">이번 라운드는 승자가 없어요.</p>}
  </>;
};

// 마감된 라운드는 승자와 각 숫자를 선택한 참가자를 다시 확인할 수 있다.
const TurnRecap = ({ room, rounds, players }: { room: Room } & Pick<NunchiNumberResult, "rounds" | "players">) => (
  <div className="number-recap">
    {rounds.map(round => <details key={round.turnNumber} className="room-details">
      <summary>{round.turnNumber}라운드 · {round.winnerId ? `${playerName(room, round.winnerId)} 승리` : "승자 없음"}</summary>
      <RevealedNumbers groups={round.groups} players={players} room={room} />
    </details>)}
  </div>
);

// 최종 방 점수는 서버가 확정한 수상 여부를 사용한다.
export const NunchiNumberStandings = ({ room, result }: { room: Room; result: NunchiNumberResult }) => {
  const winners = result.standings.filter(row => row.awarded);
  return <section className="round-section number-results">
    <h2>눈치 넘버 결과</h2>
    <p>{winners.length > 0
      ? `${winners.map(row => playerName(room, row.playerId)).join(", ")} · ${winners.length > 1 ? "공동 " : ""}1위`
      : "세 라운드 모두 승자가 없어 이번 판의 방 점수는 0점이에요."}</p>
    <ul>{result.standings.map(row => <li key={row.playerId}>
      <strong>{playerName(room, row.playerId)}</strong>
      <span>{row.wins}승{row.awarded && <b> · 방 점수 +1점</b>}</span>
    </li>)}</ul>
    <TurnRecap room={room} rounds={result.rounds} players={result.players} />
  </section>;
};

// 숫자를 누르면 현재 라운드에 한 번 확정하고, 다음 폴링부터는 서버의 제출 내역을 따른다.
export const NunchiNumberRound = ({ room, game, isHost, onRoom }: {
  room: Room; game: NunchiNumberGame; isHost: boolean; onRoom: (room: Room) => void;
}) => {
  const { submit, pending, error } = useGameMutation(room.roomId, room.gameRevision, onRoom);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const seconds = useSecondsLeft(game.endsAt, game.serverNow);
  if (game.stage === "result") return <NunchiNumberStandings room={room} result={game} />;
  const choosing = game.stage === "choosing";
  const playing = game.players.some(player => player.id === room.viewerId);
  const endpoint = `games/${encodeURIComponent(game.roundId)}/actions`;
  const canPick = playing && choosing && game.myPick === null && !pending && seconds > 0;
  const canCancel = isHost && (choosing || game.turnNumber < 3);

  return <div className="round">
    <section className="number-turn">
      <div className="number-turn-heading">
        <h2>{game.turnNumber} / 3 라운드</h2>
        <span role="timer">{choosing ? "선택 마감" : "공개 종료"} · {seconds}초</span>
      </div>
      {choosing ? <>
        <p>혼자 고른 가장 작은 숫자가 이겨요.</p>
        {playing && <div className="number-options" role="group" aria-label="숫자 선택">
          {numbers.map(number => <button key={number} type="button" disabled={!canPick}
            aria-label={`${number} 선택`} aria-pressed={game.myPick === number}
            onClick={() => void submit(endpoint, { type: "pick", turnNumber: game.turnNumber, number })}>
            {number}
          </button>)}
        </div>}
        <p role="status">{!playing ? "이번 판은 관전 중이에요." : game.myPick !== null
          ? `내 숫자 ${game.myPick} · 제출 완료` : "숫자를 누르면 선택이 확정돼요."}</p>
        <p className="game-note">{game.submittedCount} / {game.players.length}명 제출 · 모두 고르면 바로 공개해요.</p>
      </> : <>
        <p>1부터 차례로 공개해요.</p>
        <RevealedNumbers groups={game.groups} players={game.players} room={room} />
      </>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
    <TurnRecap room={room} rounds={game.rounds} players={game.players} />
    {canCancel && (confirmCancel ? <section className="cancel-round">
      <h2>이번 판을 중단할까요?</h2>
      <p>이번 판의 라운드 기록이 사라지고 방 점수는 지급되지 않아요.</p>
      <div className="game-buttons">
        <button type="button" disabled={pending} onClick={() => setConfirmCancel(false)}>계속 진행</button>
        <button type="button" disabled={pending} onClick={() => void submit(endpoint, { type: "cancel" })}>중단 확인</button>
      </div>
    </section> : <button type="button" className="quiet-button" onClick={() => setConfirmCancel(true)}>이번 판 중단</button>)}
  </div>;
};
