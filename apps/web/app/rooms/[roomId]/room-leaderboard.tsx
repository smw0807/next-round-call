import type { Room } from "../../room-api";

// 서버 순위와 누적 점수를 표시하고, 동명이인은 방에 들어온 순서로 구분한다.
export const RoomLeaderboard = ({ leaderboard, viewerId }: Pick<Room, "leaderboard" | "viewerId">) => {
  const nicknameCounts = new Map<string, number>();
  for (const { nickname } of leaderboard) {
    nicknameCounts.set(nickname, (nicknameCounts.get(nickname) ?? 0) + 1);
  }

  return (
    <section className="room-ranking">
      <h2 id="room-ranking-title">방 순위</h2>
      <table aria-labelledby="room-ranking-title">
        <thead><tr><th scope="col">순위</th><th scope="col">참가자</th><th scope="col">누적 점수</th></tr></thead>
        <tbody>
          {leaderboard.map(({ id, nickname, memberNumber, rank, score }, index) => {
            const tied = leaderboard[index - 1]?.rank === rank || leaderboard[index + 1]?.rank === rank;
            return (
              <tr key={id} className={id === viewerId ? "my-ranking" : undefined}>
                <td>{tied && "공동 "}{rank}위</td>
                <th scope="row">
                  {nickname}{id === viewerId && " (나)"}
                  {nicknameCounts.get(nickname) !== 1 && <small>입장 {memberNumber}번</small>}
                </th>
                <td>{score}점</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
};
