import { ConflictException, ForbiddenException, Injectable, ServiceUnavailableException, type OnModuleDestroy } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { matchResultPayload, type HistoryRow } from "../account-history/account-history.service.js";
import { historyDatabaseUrl } from "../account-history/history-database-url.js";
import { PrismaClient, Prisma } from "../generated/prisma/client.js";

// 오래 중단된 API도 기한을 넘긴 판의 개인 전적을 확정한 뒤 방을 지운다.
const unfinishedTimedRoom = Prisma.sql`(
  state::jsonb ->> 'format' = '2'
  AND coalesce(state::jsonb -> 'game' ->> 'kind', '') IN ('oddbid', 'nunchi-number')
  AND state::jsonb -> 'game' ->> 'roundId' IS DISTINCT FROM state::jsonb -> 'previousResult' ->> 'roundId'
)`;

export class RoomStorageConflict extends ConflictException {
  constructor() {
    super("방 상태가 바뀌었어요. 새로 확인한 뒤 다시 시도해 주세요.");
  }
}

@Injectable()
export class RoomStorage implements OnModuleDestroy {
  private readonly connectionString = process.env.DATABASE_URL;
  readonly enabled = Boolean(this.connectionString);
  private prisma?: PrismaClient;

  // 접속 실패가 인증 부정이나 없는 방으로 처리되지 않게, 저장소 오류를 일시 장애로 응답한다.
  private async access<T>(operation: (client: PrismaClient) => Promise<T>): Promise<T> {
    try {
      if (!this.prisma) {
        if (!this.connectionString) throw new Error("방 저장소 연결 설정이 필요합니다.");
        const adapter = new PrismaPg({
          connectionString: historyDatabaseUrl(this.connectionString), max: 5, connectionTimeoutMillis: 5000, query_timeout: 8000,
        });
        this.prisma = new PrismaClient({ adapter });
      }
      return await operation(this.prisma);
    } catch (error) {
      if (error instanceof RoomStorageConflict) throw error;
      // 세션 검사 직후 만료된 참가자는 일반 저장 실패 재시도 대상에서 제외하고 원본 방을 다시 읽는다.
      const adapterError = error instanceof Prisma.PrismaClientKnownRequestError ? error.meta?.driverAdapterError : undefined;
      const cause = adapterError instanceof Error ? adapterError.cause : undefined;
      if (typeof cause === "object" && cause !== null && "originalMessage" in cause &&
          cause.originalMessage === "Expired guest session") {
        throw new ForbiddenException("게스트 세션이 만료됐어요. 다시 입장해 주세요.");
      }
      throw new ServiceUnavailableException("방 저장소에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.");
    }
  }

  // 새 게스트 해시를 저장한 뒤에만 브라우저에 쿠키를 발급할 수 있다.
  async registerSession(digest: string) {
    await this.access(client => client.guestSession.create({ data: { digest } }));
  }

  // 재시작 뒤에도 같은 브라우저가 가져온 세션이 서버가 발급한 것인지 확인한다.
  async hasSession(digest: string): Promise<boolean> {
    const [session] = await this.access(client => client.$queryRaw<{ active: boolean }[]>`
      SELECT public.active_guest_session(${digest}) AS active
    `);
    return session.active;
  }

  // UUID로 생성된 방만 조회한다. 잘못된 초대 링크는 DB 오류 대신 기존의 없는 방 응답을 받는다.
  async load(id: string, includeExpired = false) {
    if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(id)) return null;
    const [room] = await this.access(client => client.$queryRaw<{ version: number; state: string; lastActivityAt: Date }[]>`
      SELECT version, state, last_activity_at AS "lastActivityAt" FROM public.stored_rooms
      WHERE id = ${id}::uuid AND (${includeExpired} OR last_activity_at > statement_timestamp() - interval '7 days')
    `);
    return room ? { ...room, lastActivityAt: room.lastActivityAt.getTime() } : null;
  }

  // 부팅 시 접속자가 없어도 마감을 진행해야 하는 방만 찾는다. 과거 형식과 이미 정산한 판은 제외한다.
  async pendingTimedRooms(): Promise<string[]> {
    const rows = await this.access(client => client.$queryRaw<{ id: string }[]>`
      SELECT id FROM public.stored_rooms WHERE ${unfinishedTimedRoom}
    `);
    return rows.map(row => row.id);
  }

  // 방 삭제로 끊긴 연결을 반영한 다음 쿼리에서 마지막 방을 잃은 세션만 파기한다.
  async cleanupExpired(): Promise<void> {
    await this.access(client => client.$transaction(async tx => {
      await tx.$executeRaw`
        DELETE FROM public.stored_rooms WHERE last_activity_at <= statement_timestamp() - interval '7 days'
        AND NOT ${unfinishedTimedRoom}
      `;
      await tx.$executeRaw`
        DELETE FROM public.guest_sessions s
        WHERE (s.unused_expires_at IS NULL OR s.unused_expires_at <= statement_timestamp())
        AND NOT EXISTS (SELECT FROM public.room_guest_sessions m WHERE m.digest = s.digest)
      `;
    }));
  }

  // 기존 버전과 만료 기한을 같은 쓰기에서 검사해 지워진 방을 오래된 요청으로 되살리지 않는다.
  async save(id: string, expectedVersion: number | null, state: string, results: readonly HistoryRow[] = [],
    lastActivityAt?: number, recoveringDeadline = false): Promise<number> {
    const version = (expectedVersion ?? 0) + 1;
    const activityTime = lastActivityAt === undefined ? null : new Date(lastActivityAt);
    const saveRoom = async (db: Prisma.TransactionClient) => {
      const count = expectedVersion === null
        ? await db.$executeRaw`
            INSERT INTO public.stored_rooms (id, version, state, last_activity_at)
            VALUES (${id}::uuid, ${version}, ${state}, coalesce(${activityTime}::timestamptz, statement_timestamp()))
            ON CONFLICT (id) DO NOTHING
          `
        : await db.$executeRaw`
            UPDATE public.stored_rooms SET state = ${state}, version = ${version},
              last_activity_at = coalesce(${activityTime}::timestamptz, last_activity_at)
            WHERE id = ${id}::uuid AND version = ${expectedVersion}
            AND (last_activity_at > statement_timestamp() - interval '7 days' OR (${recoveringDeadline} AND ${unfinishedTimedRoom}))
          `;
      if (count !== 1) throw new RoomStorageConflict();
    };
    await this.access(async client => {
      if (!results.length) return saveRoom(client);
      await client.$transaction(async tx => {
        await saveRoom(tx);
        await tx.$executeRaw`SELECT public.record_match_results(${matchResultPayload(results)}::jsonb)`;
      });
    });
    return version;
  }

  // 서버 종료 시 Prisma 연결을 반환한다.
  async onModuleDestroy() {
    await this.prisma?.$disconnect();
  }
}
