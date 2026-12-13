import { useState, type MouseEvent } from "react";
import type { ExpeditionCard, OneMoreCardGame, OneMoreCardResult } from "../../one-more-card-api";
import type { Room } from "../../room-api";
import { playerName } from "./player-name";
import { useGameMutation } from "./use-game-mutation";

const traps = {
  snake: { name: "뱀", symbol: "🐍" },
  rock: { name: "낙석", symbol: "🪨" },
  fire: { name: "불길", symbol: "🔥" },
};
const choices = { leave: "챙겨 나가기", continue: "한 장 더" };

/**
 * 보석 수나 함정 종류를 색 없이도 읽을 수 있는 카드 이름으로 변환한다.
 * @example cardName({ type: "gems", amount: 12 }) // "보석 12개"
 */
const cardName = (card: ExpeditionCard) => card.type === "gems" ? `보석 ${card.amount}개` : `${traps[card.trap].name} 함정`;

// 전원이 귀환했는지, 어떤 함정이 다시 나와서 탐험이 끝났는지 설명한다.
const expeditionEnding = (expedition: OneMoreCardResult["expeditions"][number]) =>
  expedition.endReason === "returned" ? "전원 귀환" : `${cardName(expedition.cards[expedition.cards.length - 1])} 두 번째 등장`;

// 현재 탐험과 지난 탐험에서 이미 공개된 카드만 순서대로 보여 준다.
const CardPath = ({ cards }: { cards: ExpeditionCard[] }) => (
  <ol className="expedition-path" aria-label="공개한 카드 순서">{cards.map((card, index) => (
    <li key={index} data-type={card.type}>
      <span aria-hidden="true">{card.type === "gems" ? "◆" : traps[card.trap].symbol}</span>
      {cardName(card)}
    </li>
  ))}</ol>
);

// 지난 탐험에서 어떤 함정에 걸렸는지, 각자 얼마를 확정했는지 다시 볼 수 있다.
const ExpeditionHistory = ({ room, expeditions }: { room: Room; expeditions: OneMoreCardResult["expeditions"] }) => (
  expeditions.length > 0 && <section className="round-section expedition-history">
    <h2>탐험 기록</h2>
    {expeditions.map(expedition => (
      <details key={expedition.number} className="room-details">
        <summary>{expedition.number}번째 탐험 · {expeditionEnding(expedition)}</summary>
        <CardPath cards={expedition.cards} />
        <ul className="auction-records" aria-label="이번 탐험에서 확보한 보석">{expedition.gains.map(row =>
          <li key={row.playerId}><strong>{playerName(room, row.playerId)}</strong><span>확보 {row.gems}개</span></li>)}</ul>
      </details>
    ))}
  </section>
);

// 최종 순위에는 서버가 정산한 보석 수와 실제 방 점수 수상 여부를 사용한다.
export const OneMoreCardStandings = ({ room, result }: { room: Room; result: OneMoreCardResult }) => {
  const winners = result.standings.filter(row => row.awarded);
  return <section className="round-section expedition-results">
    <h2>한 장 더? 결과</h2>
    <p>{winners.map(row => playerName(room, row.playerId)).join(", ")} · {winners.length > 1 ? "공동 1위" : "1위"}</p>
    <ul className="auction-records" aria-label="최종 보석 순위">{result.standings.map(row => (
      <li key={row.playerId}><strong>{playerName(room, row.playerId)}</strong>
        <span>보석 {row.gems}개{row.awarded && <b className="expedition-award">방 점수 +1점</b>}</span>
      </li>
    ))}</ul>
    <ExpeditionHistory room={room} expeditions={result.expeditions} />
  </section>;
};

// 판과 공개 카드 번호를 함께 전송해 새로고침하거나 두 탭을 열어도 같은 카드에 한 번만 선택한다.
export const OneMoreCardRound = ({ room, game, isHost, onRoom }: {
  room: Room; game: OneMoreCardGame; isHost: boolean; onRoom: (room: Room) => void;
}) => {
  const { submit, pending, error } = useGameMutation(room.roomId, room.gameRevision, onRoom);
  const [confirmCancel, setConfirmCancel] = useState(false);
  if (game.stage === "result") return <OneMoreCardStandings room={room} result={game} />;

  const latest = game.cards[game.cards.length - 1];
  const previous = game.expeditions.at(-1);
  const activeCount = game.explorers.filter(row => row.exploring).length;
  const me = game.explorers.find(row => row.playerId === room.viewerId);
  const seenTraps = game.cards.flatMap(card => card.type === "trap" ? [traps[card.trap].name] : []);
  const endpoint = `games/${encodeURIComponent(game.roundId)}/actions`;
  // 마지막 제출로 즉시 새 카드가 열려도 한 번의 더블클릭이 두 카드의 선택을 확정하지 않게 한다.
  const choose = (event: MouseEvent<HTMLButtonElement>, choice: keyof typeof choices) => {
    if (event.detail > 1) return;
    void submit(endpoint, { type: "choose", choice, expeditionNumber: game.expeditionNumber, cardNumber: game.cards.length });
  };

  return <div className="round">
    <section className="expedition-turn" aria-label="이번 탐험">
      <h2>{game.expeditionNumber}번째 탐험 <span>/ 3</span></h2>
      {game.cards.length === 1 && previous && <p className="game-note" role="status">직전 탐험 종료 · {expeditionEnding(previous)}</p>}
      <div className="expedition-card" data-type={latest.type} aria-live="polite">
        <span className="expedition-symbol" aria-hidden="true">{latest.type === "gems" ? "◆" : traps[latest.trap].symbol}</span>
        <div><small>{game.cards.length}번째 카드</small><strong>{cardName(latest)}</strong>
          {latest.type === "gems" && <small>탐험 중인 {activeCount}명이 {Math.floor(latest.amount / activeCount)}개씩 나눠 가져요.</small>}
        </div>
      </div>
      <p className="game-note">{seenTraps.length > 0
        ? `다시 나오면 탐험이 끝나는 함정 · ${seenTraps.join(", ")}`
        : "같은 함정이 두 번 나오면 들고 있는 보석을 잃어요."}</p>
      {game.cards.length > 1 && <CardPath cards={game.cards} />}
      {me && <dl className="expedition-wallet">
        <div><dt>내가 확보한 보석</dt><dd>{me.banked}개</dd></div>
        <div><dt>들고 있는 보석</dt><dd>{me.carrying}개</dd></div>
      </dl>}
      {!me && <p>이번 판은 관전 중이에요.</p>}
      {me && !me.exploring && <p>보석을 챙겨 나왔어요. 남은 탐험자들의 선택을 기다리고 있어요.</p>}
      {me?.exploring && (game.myChoice
        ? <p role="status"><strong>내 선택 · {choices[game.myChoice]}</strong></p>
        : <div className="game-buttons expedition-choices" role="group" aria-label="비밀 선택">
          <button type="button" disabled={pending} onClick={event => choose(event, "leave")}>챙겨 나가기</button>
          <button type="button" className="primary" disabled={pending} onClick={event => choose(event, "continue")}>한 장 더</button>
        </div>)}
      <p className="game-note" role="status">{activeCount}명 중 {game.submittedCount}명 선택 · 모두 고르면 공개해요.</p>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
    <details className="room-details">
      <summary>탐험자별 보석</summary>
      <ul className="auction-records">{game.explorers.map(row => <li key={row.playerId}>
        <strong>{playerName(room, row.playerId)}<small className="expedition-place">{row.exploring ? "탐험 중" : "귀환"}</small></strong>
        <span>확보 {row.banked}개<br />소지 {row.carrying}개</span>
      </li>)}</ul>
    </details>
    <ExpeditionHistory room={room} expeditions={game.expeditions} />
    {isHost && (confirmCancel ? <section className="cancel-round">
      <h2>이번 판을 중단할까요?</h2>
      <p>이번 판의 탐험 기록이 사라지고 방 점수는 지급되지 않아요.</p>
      <div className="game-buttons">
        <button type="button" disabled={pending} onClick={() => setConfirmCancel(false)}>계속 진행</button>
        <button type="button" disabled={pending} onClick={() => void submit(endpoint, { type: "cancel" })}>중단 확인</button>
      </div>
    </section> : <button type="button" className="quiet-button" onClick={() => setConfirmCancel(true)}>이번 판 중단</button>)}
  </div>;
};
