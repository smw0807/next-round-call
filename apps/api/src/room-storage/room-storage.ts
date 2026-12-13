import { ConflictException, Injectable, ServiceUnavailableException, type OnModuleDestroy } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { matchResultPayload, type HistoryRow } from "../account-history/account-history.service.js";
import { historyDatabaseUrl } from "../account-history/history-database-url.js";
import { PrismaClient, type Prisma } from "../generated/prisma/client.js";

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
      throw new ServiceUnavailableException("방 저장소에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.");
    }
  }

  // 새 게스트 해시를 저장한 뒤에만 브라우저에 쿠키를 발급할 수 있다.
  async registerSession(digest: string) {
    await this.access(client => client.guestSession.create({ data: { digest } }));
  }

  // 재시작 뒤에도 같은 브라우저가 가져온 세션이 서버가 발급한 것인지 확인한다.
  async hasSession(digest: string): Promise<boolean> {
    const stored = await this.access(client => client.guestSession.findUnique({ where: { digest } }));
    return stored !== null;
  }

  // UUID로 생성된 방만 조회한다. 잘못된 초대 링크는 DB 오류 대신 기존의 없는 방 응답을 받는다.
  async load(id: string): Promise<{ version: number; state: string } | null> {
    if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(id)) return null;
    return this.access(client => client.storedRoom.findUnique({ where: { id }, select: { version: true, state: true } }));
  }

  // 부팅 시 접속자가 없어도 마감을 진행해야 하는 방만 찾는다. 과거 형식과 이미 정산한 판은 제외한다.
  async pendingTimedRooms(): Promise<string[]> {
    const rows = await this.access(client => client.$queryRaw<{ id: string }[]>`
      SELECT id FROM public.stored_rooms
      WHERE state::jsonb ->> 'format' = '2'
        AND state::jsonb -> 'game' ->> 'kind' IN ('oddbid', 'nunchi-number')
        AND state::jsonb -> 'game' ->> 'roundId' IS DISTINCT FROM state::jsonb -> 'previousResult' ->> 'roundId'
    `);
    return rows.map(row => row.id);
  }

  // 중복 생성과 오래된 덮어쓰기를 거절하고, 경기 종료 시 방 점수와 개인 전적을 함께 커밋한다.
  async save(id: string, expectedVersion: number | null, state: string, results: readonly HistoryRow[] = []): Promise<number> {
    const version = (expectedVersion ?? 0) + 1;
    const saveRoom = async (db: Prisma.TransactionClient) => {
      const changed = expectedVersion === null
        ? await db.storedRoom.createMany({ data: [{ id, version, state }], skipDuplicates: true })
        : await db.storedRoom.updateMany({ where: { id, version: expectedVersion }, data: { version, state } });
      if (changed.count !== 1) throw new RoomStorageConflict();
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
