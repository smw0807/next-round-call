"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { useAccount } from "../auth/account-provider";
import { getAuthClient, safeReturnPath } from "../auth/client";
import { gameOptions } from "../rooms/[roomId]/game-options";

type GameStats = { gameId: string; played: number; wins: number; losses: number };
type Match = { roomId: string; matchNumber: number; gameId: string; finishedAt: string; won: boolean; score: number };
type History = { byGame: GameStats[]; recent: Match[] };

const gameTitles = new Map<string, string>(Object.values(gameOptions).map((game) => [game.id, game.title]));
const dateFormat = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });

// 전적 API에서 날짜·경기 수·승패·점수를 화면에 사용할 수 있는지 확인한다.
const isHistory = (value: unknown): value is History => {
  const isRecord = (row: unknown): row is Record<string, unknown> => row !== null && typeof row === "object";
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  return isRecord(value) && Array.isArray(value.byGame) && Array.isArray(value.recent) &&
    value.byGame.every((row: unknown) => isRecord(row) && typeof row.gameId === "string" &&
      count(row.played) && count(row.wins) && count(row.losses) && row.played === row.wins + row.losses) &&
    value.recent.every((row: unknown) => isRecord(row) && typeof row.roomId === "string" &&
      count(row.matchNumber) && row.matchNumber > 0 && typeof row.gameId === "string" &&
      typeof row.finishedAt === "string" && Number.isFinite(Date.parse(row.finishedAt)) &&
      typeof row.won === "boolean" && count(row.score));
};

// 요청을 시작한 계정의 전적만 읽고, 화면을 떠나거나 계정이 바뀌면 응답을 버린다.
const AccountHistory = ({ accountId }: { accountId: string }) => {
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const auth = await getAuthClient()?.auth.getSession();
      const session = auth?.data.session;
      if (!session || session.user.id !== accountId) throw new Error("로그인이 만료됐어요. 다시 로그인해 주세요.");
      const response = await fetch("/api/me/history", {
        headers: { Authorization: `Bearer ${session.access_token}` }, cache: "no-store", signal: controller.signal,
      });
      if (response.status === 401) throw new Error("로그인을 확인하지 못했어요. 로그아웃 후 다시 로그인해 주세요.");
      if (!response.ok) throw new Error("전적을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.");
      const data: unknown = await response.json();
      if (!isHistory(data)) throw new Error("전적 정보를 읽을 수 없어요. 잠시 후 다시 시도해 주세요.");
      if (!controller.signal.aborted) setHistory(data);
    };
    void load().catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error && !(cause instanceof TypeError)
        ? cause.message : "전적을 불러오지 못했어요. 연결 상태를 확인해 주세요.");
    });
    return () => controller.abort();
  }, [accountId, attempt]);

  if (error) return <>
    <p className="error" role="alert">{error}</p>
    <button className="quiet-button" type="button" onClick={() => { setError(""); setAttempt(attempt + 1); }}>다시 불러오기</button>
  </>;
  if (!history) return <p className="intro" role="status">전적을 불러오고 있어요…</p>;
  if (history.byGame.length === 0 && history.recent.length === 0) {
    return <p className="intro">아직 완료한 경기가 없어요. 로그인한 채 경기를 마치면 이곳에서 승패를 볼 수 있어요.</p>;
  }
  return <>
    <section className="room-ranking">
      <h2 id="my-stats">게임별 전적</h2>
      <table aria-labelledby="my-stats">
        <thead><tr><th scope="col">게임</th><th scope="col">경기 수</th><th scope="col">승</th><th scope="col">패</th></tr></thead>
        <tbody>{history.byGame.map((row) => <tr key={row.gameId}>
          <th scope="row">{gameTitles.get(row.gameId) ?? row.gameId}</th>
          <td>{row.played}</td><td>{row.wins}</td><td>{row.losses}</td>
        </tr>)}</tbody>
      </table>
    </section>
    <section className="recent-matches">
      <h2>최근 경기</h2>
      <ol>{history.recent.map((match) => <li key={`${match.roomId}-${match.matchNumber}`}>
        <div><strong>{gameTitles.get(match.gameId) ?? match.gameId}</strong>
          <time dateTime={match.finishedAt}>{dateFormat.format(new Date(match.finishedAt))}</time></div>
        <span>{match.won ? "승리" : "패배"} · {match.score}점</span>
      </li>)}</ol>
    </section>
  </>;
};

// 계정이 바뀔 때마다 전적 목록을 새로 마운트해 이전 계정의 기록을 지운다.
const HistoryPage = ({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) => {
  const next = safeReturnPath(use(searchParams).next);
  const account = useAccount();
  return (
    <main className="panel">
      <h1>내 전적</h1>
      {account === undefined ? <p role="status">계정을 확인하고 있어요…</p>
        : account ? <AccountHistory key={account.id} accountId={account.id} />
        : <p className="intro">내 전적을 보려면 <Link href="/login?next=/history">로그인</Link>해 주세요.</p>}
      <nav className="history-links" aria-label="내 전적 메뉴">
        <Link href={next.startsWith("/rooms/") ? next : "/"}>{next.startsWith("/rooms/") ? "방으로 돌아가기" : "첫 화면으로"}</Link>
        {account && <Link href="/account/delete">회원 탈퇴</Link>}
      </nav>
    </main>
  );
};

export default HistoryPage;
