import Image from "next/image";
import { useEffect, useState, type FormEvent } from "react";
import type { OddBidGame, OddBidResult } from "../../oddbid-api";
import type { Room } from "../../room-api";
import { useGameMutation } from "./use-game-mutation";

/**
 * 동명이인은 방 입장 번호로 구분하고 본인 이름을 표시한다.
 * @example bidderName(room, game.highestBidderId)
 */
const bidderName = (room: Room, id: string) => {
  const bidder = room.leaderboard.find(member => member.id === id);
  if (!bidder) return "참가자";
  const shared = room.leaderboard.some(member => member.id !== id && member.nickname === bidder.nickname);
  return bidder.nickname + (shared ? ` (입장 ${bidder.memberNumber}번)` : "") + (id === room.viewerId ? " (나)" : "");
};

// 경매 총점과 방 점수를 구분하고, 달성 여부와 합산 근거를 최종 결과에서 공개한다.
export const OddBidStandings = ({ standings, room }: { standings: OddBidResult["standings"]; room: Room }) => {
  const ranks = standings.map(entry => entry.rank);
  return <section className="round-section auction-results">
    <h2>OddBid 경매 결과</h2>
    <ol>
      {standings.map(entry => <li key={entry.playerId}>
        <div className="auction-line">
          <strong>{ranks.indexOf(entry.rank) !== ranks.lastIndexOf(entry.rank) && "공동 "}{entry.rank}위 · {bidderName(room, entry.playerId)}</strong>
          {entry.rank === 1 && <span className="auction-award">방 점수 +1점</span>}
        </div>
        <p>경매 총점 <b>{entry.total}점</b></p>
        <p className="game-note">남은 코인 {entry.coins} + 물건 가치 {entry.itemScore} + 임무 보너스 {entry.missionScore}</p>
        <p className="game-note">{entry.mission.title} · {entry.missionScore > 0 ? "달성" : "미달성"}</p>
      </li>)}
    </ol>
  </section>;
};

/**
 * 서버에서 알려준 남은 시간을 기준으로 다음 접속 확인 사이의 카운트다운을 표시한다.
 * @example const seconds = useSecondsLeft(game.endsAt, game.serverNow);
 */
const useSecondsLeft = (endsAt: number | null, serverNow: number) => {
  const duration = Math.max(0, (endsAt ?? serverNow) - serverNow);
  const [seconds, setSeconds] = useState(Math.ceil(duration / 1000));
  useEffect(() => {
    const localEnd = performance.now() + duration;
    const tick = () => setSeconds(Math.max(0, Math.ceil((localEnd - performance.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [duration, serverNow]);
  return seconds;
};

// 입찰은 버튼을 눌렀을 때 표시 중인 물건의 식별자와 금액으로 한 번만 보낸다.
const AuctionLot = ({ room, game, pending, onBid }: {
  room: Room; game: OddBidGame; pending: boolean; onBid: (auctionId: string, amount: number) => void;
}) => {
  const seconds = useSecondsLeft(game.endsAt, game.serverNow);
  const [draft, setDraft] = useState<string | null>(null);
  const viewer = game.players.find(player => player.id === room.viewerId);
  const minimum = game.highestBid + 5;
  const leading = game.highestBidderId === room.viewerId;
  const value = draft ?? String(minimum);
  const amount = Number(value);
  const valid = !!viewer && /^\d+$/u.test(value) && Number.isSafeInteger(amount) &&
    amount >= minimum && amount % 5 === 0 && amount <= viewer.coins;
  const canBid = valid && !pending && !leading && seconds > 0 && game.stage === "auction";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canBid || !game.auctionId) return;
    onBid(game.auctionId, amount);
    setDraft(null);
  };
  const { item } = game;
  const isAuction = game.stage === "auction";
  return <section className="auction-lot" aria-label="현재 경매">
    <div className="auction-line">
      <strong>경매 {game.lotNumber} / 5</strong>
      <span role="timer">{isAuction ? "입찰 마감" : "결과 공개"} · {seconds}초</span>
    </div>
    <div className="auction-item">
      <Image src={`/oddbid/${item.id}.webp`} width={360} height={280} alt="" unoptimized />
      <p className="auction-item-meta">{item.category} · 가치 {item.value}점</p>
      <h2>{item.name}</h2>
      <p className="game-note">{item.subtitle}</p>
    </div>
    <p className="auction-price" role="status">
      {game.highestBidderId
        ? <>{isAuction ? "최고 입찰" : "낙찰"} · {bidderName(room, game.highestBidderId)} <strong>{game.highestBid}코인</strong></>
        : isAuction ? "첫 입찰을 기다리고 있어요." : "입찰자가 없어 유찰됐어요."}
    </p>
    {viewer && isAuction && <form className="round-form" onSubmit={submit}>
      <label htmlFor="bid-amount">입찰 금액</label>
      <div className="auction-line">
        <input id="bid-amount" inputMode="numeric" autoComplete="off" value={value}
          onChange={event => setDraft(event.target.value)} disabled={pending || leading || seconds === 0}
          aria-invalid={draft !== null && !valid} aria-describedby="bid-limit" />
        <button type="submit" className="auction-bid" disabled={!canBid}>
          {pending ? "입찰 중…" : leading ? "최고 입찰 중" : "입찰하기"}
        </button>
      </div>
      <p className="game-note" id="bid-limit">내 잔액 {viewer.coins}코인 · 최소 {minimum}코인부터 5코인 단위</p>
    </form>}
    {game.bidHistory.length > 0 && <details className="room-details">
      <summary>이번 물건 입찰 기록</summary>
      <ol className="auction-records" aria-label="최근 입찰 순서">{game.bidHistory.map(bid =>
        <li key={bid.amount}><strong>{bidderName(room, bid.playerId)}</strong><span>{bid.amount}코인</span></li>)}</ol>
    </details>}
  </section>;
};

// 한 세트의 비밀 임무, 현재 입찰과 이미 마감된 경매를 같은 방 화면에서 이어간다.
export const OddBidRound = ({ room, game, isHost, onRoom }: {
  room: Room; game: OddBidGame; isHost: boolean; onRoom: (room: Room) => void;
}) => {
  const { submit, pending, error } = useGameMutation(room.roomId, room.gameRevision, onRoom);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const endpoint = `games/${encodeURIComponent(game.roundId)}/actions`;
  if (game.stage === "result") return <OddBidStandings standings={game.standings} room={room} />;
  const canCancel = isHost && (game.stage === "auction" || game.lotNumber < 5);
  return <div className="round">
    {game.myMission ? <details className="auction-mission">
      <summary>내 비밀 임무</summary>
      <h2>{game.myMission.title}</h2>
      <p>{game.myMission.description} <b>달성 시 +{game.myMission.bonus}점</b></p>
      {game.myMission.targetItem && <p className="game-note">목표 물건이 이번 판에 나오지 않을 수도 있어요.</p>}
    </details> : <p className="game-note">이번 판은 관전 중이에요. 다음 판부터 경매에 참여할 수 있어요.</p>}

    <AuctionLot key={game.auctionId} room={room} game={game} pending={pending}
      onBid={(auctionId, amount) => void submit(endpoint, { type: "bid", auctionId, amount })} />
    {error && <p role="alert" className="error">{error}</p>}
    {game.lotResults.length > 0 && <section className="round-section">
      <h2>낙찰 기록</h2>
      <ol className="auction-records">{game.lotResults.map(lot => <li key={lot.lotNumber}>
        <strong>{lot.item.name}</strong>
        <span>{lot.winnerId ? `${bidderName(room, lot.winnerId)} · ${lot.price}코인` : "유찰"}</span>
      </li>)}</ol>
    </section>}
    <details className="room-details">
      <summary>참가자 잔액과 점수 규칙</summary>
      <ul className="auction-records">{game.players.map(player => <li key={player.id}>
        <strong>{bidderName(room, player.id)}</strong><span>{player.coins}코인</span>
      </li>)}</ul>
      <p className="game-note">경매 5회 후 남은 코인, 물건 가치, 임무 보너스를 합산해요. 총점 1위는 공동 1위를 포함해 방 점수를 1점씩 받아요.</p>
    </details>
    {canCancel && (confirmCancel ? <section className="cancel-round">
      <h2>이번 판을 중단할까요?</h2>
      <p>이번 경매 5회의 기록이 사라지고 방 점수는 지급되지 않아요.</p>
      <div className="game-buttons">
        <button type="button" disabled={pending} onClick={() => setConfirmCancel(false)}>계속 진행</button>
        <button type="button" disabled={pending} onClick={() => void submit(endpoint, { type: "cancel" })}>중단 확인</button>
      </div>
    </section> : <button type="button" className="quiet-button" onClick={() => setConfirmCancel(true)}>이번 판 중단</button>)}
  </div>;
};
