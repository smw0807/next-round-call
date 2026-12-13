import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { historyDatabaseUrl } from "./history-database-url.js";

export class MatchHistoryRepository {
  private prisma?: PrismaClient;

  constructor(private readonly connectionString: string) {}

  // DB 설정 오류가 게스트 플레이를 막지 않도록 첫 전적 요청에서 연결 풀을 준비한다.
  private get client(): PrismaClient {
    if (!this.prisma) {
      const adapter = new PrismaPg({
        connectionString: historyDatabaseUrl(this.connectionString), max: 5, connectionTimeoutMillis: 5000, query_timeout: 8000,
      });
      this.prisma = new PrismaClient({ adapter });
    }
    return this.prisma;
  }

  // 전송 대기열에 보관한 JSON을 그대로 전달해 탈퇴 계정 제외와 중복 방지를 DB에서 함께 처리한다.
  async recordMatch(payload: string) {
    await this.client.$executeRaw`SELECT public.record_match_results(${payload}::jsonb)`;
  }

  // 본인 확인을 마친 계정을 삭제한다. FK와 방 연결 해제 트리거도 같은 트랜잭션에서 실행된다.
  async withdrawAccount(userId: string) {
    await this.client.$executeRaw`SELECT public.withdraw_account(${userId}::uuid)`;
  }

  // 두 조회가 같은 시점의 본인 전적을 보도록 역할과 RLS 소유자를 이 트랜잭션 안에서만 설정한다.
  async readHistory(userId: string) {
    const where = { userId };
    const [, , recent, groups] = await this.client.$transaction([
      this.client.$executeRaw`SET LOCAL ROLE authenticated`,
      this.client.$queryRaw`SELECT set_config('request.jwt.claim.sub', ${userId}, true)`,
      this.client.accountMatchResult.findMany({
        where, take: 30, orderBy: [{ finishedAt: "desc" }, { roomId: "asc" }, { matchNumber: "desc" }],
        select: { roomId: true, matchNumber: true, gameId: true, finishedAt: true, won: true, score: true },
      }),
      this.client.accountMatchResult.groupBy({
        where, by: ["gameId", "won"], orderBy: { gameId: "asc" }, _count: { _all: true },
      }),
    ], { isolationLevel: "RepeatableRead" });

    const totals = new Map<string, { gameId: string; played: number; wins: number; losses: number }>();
    for (const { gameId, won, _count } of groups) {
      const total = totals.get(gameId) ?? { gameId, played: 0, wins: 0, losses: 0 };
      total.played += _count._all;
      total[won ? "wins" : "losses"] += _count._all;
      totals.set(gameId, total);
    }
    return {
      // 점수 열의 CHECK 제약이 자바스크립트 안전 정수 범위를 보장한다.
      recent: recent.map(row => ({ ...row, finishedAt: row.finishedAt.toISOString(), score: Number(row.score) })),
      byGame: [...totals.values()],
    };
  }

  // 서버 종료 시 풀에 남은 연결을 반환한다.
  close() {
    return this.prisma?.$disconnect();
  }
}
