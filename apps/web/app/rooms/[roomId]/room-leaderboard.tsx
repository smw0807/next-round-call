import type { ReactNode } from "react";
import type { Room } from "../../room-api";
import { gameOptions } from "./game-options";

// 종합 순위는 방 전체 점수로, 경기 승자와 이전 우승 기록은 해당 경기 점수로 표시한다.
export const RoomLeaderboard = ({ room, children }: { room: Room; children?: ReactNode }) => {
  const { leaderboard, matchLeaderboard, finalWinnerIds, viewerId } = room;
  const nicknameCounts = new Map<string, number>();
  for (const { nickname } of leaderboard) {
    nicknameCounts.set(nickname, (nicknameCounts.get(nickname) ?? 0) + 1);
  }
  const matchScores = new Map(matchLeaderboard.map((entry) => [entry.id, entry.score]));
  const winners = matchLeaderboard.filter((entry) => finalWinnerIds.includes(entry.id));
  const pastMatches = room.matchHistory.filter((match) => match.matchNumber < room.matchNumber);
  // 현재 순위표와 과거 기록에서 같은 참가자를 입장 번호로 식별한다.
  const playerName = ({ id, nickname, memberNumber }: Room["leaderboard"][number]) => (
    <>{nickname}{id === viewerId && " (나)"}
      {nicknameCounts.get(nickname) !== 1 && <small>입장 {memberNumber}번</small>}
    </>
  );

  return (
    <>
      {winners.length > 0 && <section className="final-winners" aria-labelledby="final-winners-title">
        <h2 id="final-winners-title">{room.matchNumber}번째 경기 {winners.length > 1 ? "공동 최종 승자" : "최종 승자"}</h2>
        <ul>{winners.map((entry) => <li key={entry.id}>
          <strong>{playerName(entry)}</strong><span>{entry.score}점</span>
        </li>)}</ul>
      </section>}
      {children}
      <section className="room-ranking">
        <h2 id="room-ranking-title">방 종합 순위</h2>
        <table aria-labelledby="room-ranking-title">
          <thead><tr><th scope="col">순위</th><th scope="col">참가자</th>
            {room.matchNumber > 1 && <th scope="col">이번 경기</th>}<th scope="col">누적 점수</th></tr></thead>
          <tbody>
            {leaderboard.map((entry, index) => {
              const { id, rank, score } = entry;
              const tied = leaderboard[index - 1]?.rank === rank || leaderboard[index + 1]?.rank === rank;
              return (
                <tr key={id} className={id === viewerId ? "my-ranking" : undefined}>
                  <td>{tied && "공동 "}{rank}위</td>
                  <th scope="row">{playerName(entry)}</th>
                  {room.matchNumber > 1 && <td>{matchScores.get(id)}점</td>}
                  <td>{score}점</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      {pastMatches.length > 0 && <details className="room-details match-history">
        <summary>이전 경기 기록</summary>
        <ol>{pastMatches.map((match) => <li key={match.matchNumber}>
          <h3>{match.matchNumber}번째 경기 · {gameOptions[match.gameId].title}</h3>
          <p>목표 {match.targetScore}점 · {match.winnerIds.length > 1 ? "공동 우승" : "우승"}</p>
          <ul>{match.leaderboard.filter((entry) => match.winnerIds.includes(entry.id)).map((winner) =>
            <li key={winner.id}><strong>{playerName(winner)}</strong> {winner.score}점</li>)}</ul>
        </li>)}</ol>
      </details>}
    </>
  );
};
