import { useState, type FormEvent } from "react";
import type { LiarGame, LiarResult, Room } from "../../room-api";
import { useGameMutation } from "./use-game-mutation";

const resultReasons: Record<LiarResult["reason"], string> = {
  tie: "최다 득표자가 동률이라 라이어가 살아남았어요.",
  wrongSuspect: "시민이 최다 득표를 받아 라이어가 살아남았어요.",
  correctGuess: "지목된 라이어가 마지막에 제시어를 맞혀 역전했어요.",
  wrongGuess: "시민들이 라이어를 찾아냈고, 라이어의 마지막 추측이 빗나갔어요.",
};

// 이번 판의 승패와 지난 판의 공개 기록에 같은 판정 설명을 사용한다.
export const RoundResult = ({ result, liarTurnName, leaderboard, previous = false }: {
  result: LiarResult;
  liarTurnName: string;
  leaderboard: Room["leaderboard"];
  previous?: boolean;
}) => {
  const liar = leaderboard.find((entry) => entry.id === result.liarId);
  const sharedNickname = liar && leaderboard.some((entry) => entry.id !== liar.id && entry.nickname === liar.nickname);
  const liarLabel = sharedNickname ? `발언 ${liarTurnName} (입장 ${liar.memberNumber}번)` : liarTurnName;
  return (
    <section className="round-result" aria-live={previous ? undefined : "polite"}>
      <h2>{previous && "지난 판 · "}{result.winner === "liar" ? "라이어 승리" : "시민 승리"}</h2>
      <p>{resultReasons[result.reason]}</p>
      <dl>
        <div><dt>라이어</dt><dd>{liarLabel}</dd></div>
        <div><dt>{previous ? "지난 판 제시어" : "제시어"}</dt><dd>{result.word}</dd></div>
        <div><dt>마지막 추측</dt><dd>{result.guess ?? "없음"}</dd></div>
        <div><dt>획득 점수</dt><dd>{result.winner === "liar" ? "라이어 +1점" : "시민 각 +1점"}</dd></div>
      </dl>
      {!previous && <a href="#room-ranking-title">방 종합 순위 보기</a>}
    </section>
  );
};

// 한 화면을 다른 사람에게 보여 주더라도 역할 카드는 본인이 눌러야 열린다.
const RoleCard = ({ game }: { game: LiarGame }) => {
  const [revealed, setRevealed] = useState(false);
  if (game.role === "spectator") {
    return <p className="game-note">이번 판은 관전 중이에요. 다음 판이 시작되면 함께 플레이할 수 있어요.</p>;
  }
  return (
    <section className="role-card">
      <div className="role-heading">
        <h2>내 역할</h2>
        <button type="button" aria-expanded={revealed} onClick={() => setRevealed(!revealed)}>
          {revealed ? "역할 숨기기" : "내 역할 확인"}
        </button>
      </div>
      {revealed && (game.role === "civilian"
        ? <p>시민 · 내 제시어 <strong>{game.word}</strong></p>
        : <p><strong>라이어</strong>입니다. 친구들의 힌트에서 제시어를 추리해 보세요.</p>)}
    </section>
  );
};

// 현재 차례의 한 줄 힌트나 마지막 추측을 확인한 뒤 전송한다.
const WordForm = ({ guess = false, pending, onSubmit }: {
  guess?: boolean;
  pending: boolean;
  onSubmit: (text: string) => void;
}) => {
  const [text, setText] = useState("");
  const limit = guess ? 30 : 80;
  const trimmed = text.normalize("NFC").trim();
  const length = [...trimmed].length;
  const valid = length > 0 && length <= limit;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid) onSubmit(trimmed);
  };
  return (
    <form className="round-form" onSubmit={submit}>
      <label htmlFor="round-word">{guess ? "제시어 추측" : "내 힌트"}</label>
      <input id="round-word" value={text} onChange={(event) => setText(event.target.value)}
        required autoComplete="off" aria-describedby="word-limit" disabled={pending} />
      <p className="game-note" id="word-limit">{guess ? "정답은 한 번만 제출할 수 있어요." : "제시어를 직접 말하지 않고 설명해 주세요."} {length}/{limit}자</p>
      <button type="submit" className="primary" disabled={!valid || pending}>
        {guess ? "정답 제출" : "힌트 제출"}
      </button>
    </form>
  );
};

// 라운드 시작 때 확정된 참가자와 현재 세션이 할 수 있는 행동을 보여 준다.
export const LiarRound = ({ room, isHost, game, onRoom }: {
  room: Room;
  isHost: boolean;
  game: LiarGame;
  onRoom: (room: Room) => void;
}) => {
  const [target, setTarget] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const { viewerId } = room;
  const { submit, pending, error } = useGameMutation(room.roomId, room.gameRevision, onRoom);
  const endpoint = `games/${encodeURIComponent(game.roundId)}/actions`;
  // 닉네임이 같아도 발언 순서로 참가자를 구분한다.
  const playerName = (id: string | null) => {
    const index = game.players.findIndex((player) => player.id === id);
    return index === -1 ? "참가자" : `${index + 1}번 ${game.players[index].nickname}`;
  };
  const vote = (event: FormEvent) => {
    event.preventDefault();
    if (target) void submit(endpoint, { type: "vote", targetId: target });
  };
  const { result } = game;
  return (
    <div className="round">
      <p className="round-category">제시어 분야 · {game.category}</p>
      {!result && <RoleCard game={game} />}

      {game.stage === "clues" && <section className="round-section">
        <h2>힌트 설명 <span>{game.clues.length}/{game.players.length}</span></h2>
        <p role="status">{playerName(game.turnId)}의 차례예요.</p>
        {game.turnId === viewerId && game.role !== "spectator" &&
          <WordForm pending={pending} onSubmit={(text) => void submit(endpoint, { type: "clue", text })} />}
      </section>}

      {game.stage === "vote" && <section className="round-section">
        <h2>라이어 투표 <span>{game.votesCast}/{game.players.length}</span></h2>
        {game.myVote ? <p role="status">{playerName(game.myVote)}에게 투표했어요.</p>
          : game.role === "spectator" ? <p>참가자들이 투표하고 있어요.</p>
          : <form className="round-form" onSubmit={vote}>
            <label htmlFor="vote-target">누가 라이어일까요?</label>
            <select id="vote-target" value={target} onChange={(event) => setTarget(event.target.value)} required disabled={pending}>
              <option value="">참가자 선택</option>
              {game.players.filter((player) => player.id !== viewerId).map((player) =>
                <option key={player.id} value={player.id}>{playerName(player.id)}</option>)}
            </select>
            <p className="game-note">투표는 한 번만 할 수 있어요. 최다 득표가 동률이면 라이어가 승리해요.</p>
            <button type="submit" className="primary" disabled={!target || pending}>투표하기</button>
          </form>}
      </section>}

      {game.stage === "guess" && <section className="round-section">
        <h2>라이어의 마지막 추측</h2>
        <p>라이어가 지목됐어요. 제시어를 맞히면 라이어가 역전승해요.</p>
        {game.role === "liar" &&
          <WordForm guess pending={pending} onSubmit={(text) => void submit(endpoint, { type: "guess", text })} />}
      </section>}

      {result && <RoundResult result={result} liarTurnName={playerName(result.liarId)} leaderboard={room.leaderboard} />}

      <section className="round-section">
        <h2>힌트 목록</h2>
        <ol className="clue-list">
          {game.players.map((player) => {
            const clue = game.clues.find((entry) => entry.playerId === player.id);
            return <li key={player.id}>
              <strong>{player.nickname}{player.id === viewerId && " (나)"}</strong>
              <p>{clue?.text ?? (player.id === game.turnId ? "설명 중" : "차례 대기")}</p>
            </li>;
          })}
        </ol>
      </section>

      {isHost && !result && (confirmCancel ? <section className="cancel-round">
        <h2>이번 판을 중단할까요?</h2>
        <p>지금까지 제출한 힌트와 투표가 지워집니다.</p>
        <div className="game-buttons">
          <button type="button" disabled={pending} onClick={() => setConfirmCancel(false)}>계속 진행</button>
          <button type="button" disabled={pending} onClick={() => void submit(endpoint, { type: "cancel" })}>중단 확인</button>
        </div>
      </section> : <button type="button" className="quiet-button" onClick={() => setConfirmCancel(true)}>이번 판 중단</button>)}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
};
