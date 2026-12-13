import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, ServiceUnavailableException,
  UnauthorizedException, type OnModuleDestroy, type OnModuleInit,
} from "@nestjs/common";
import { MatchHistoryRepository } from "./match-history.repository.js";

export type HistoryRow = {
  roomId: string; matchNumber: number; gameId: string; finishedAt: string;
  userId: string; won: boolean; score: number;
};
type VerifiedAccount = { userId: string; expiresAt: number; signedInAt: number };
const withdrawalSignInWindow = 10 * 60_000;

/**
 * 서버 정산 결과를 Postgres 함수와 SQLite 전송 대기열이 공유하는 형식으로 변환한다.
 * @example const payload = matchResultPayload(rows);
 */
export const matchResultPayload = (rows: readonly HistoryRow[]): string => JSON.stringify(rows.map(row => ({
  user_id: row.userId, room_id: row.roomId, match_number: row.matchNumber, game_id: row.gameId,
  finished_at: row.finishedAt, won: row.won, score: row.score,
})));

/** Supabase가 검증할 토큰에서 만료 시각과 마지막 비밀번호·OAuth 로그인 시각을 읽는다. @example tokenTimes(accessToken) */
const tokenTimes = (token: string) => {
  try {
    const claims: unknown = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    if (!claims || typeof claims !== "object" || !("exp" in claims) ||
        typeof claims.exp !== "number" || !Number.isSafeInteger(claims.exp)) return null;
    let signedInAt = 0;
    if ("amr" in claims && Array.isArray(claims.amr)) {
      const methods: unknown[] = claims.amr;
      for (const entry of methods) {
        if (entry && typeof entry === "object" && "method" in entry && (entry.method === "password" || entry.method === "oauth") &&
            "timestamp" in entry && typeof entry.timestamp === "number" && Number.isSafeInteger(entry.timestamp)) {
          signedInAt = Math.max(signedInAt, entry.timestamp * 1000);
        }
      }
    }
    return { expiresAt: claims.exp * 1000, signedInAt };
  } catch {
    return null;
  }
};

@Injectable()
export class AccountHistoryService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(AccountHistoryService.name);
  private readonly url = process.env.SUPABASE_URL?.replace(/\/$/, "");
  private readonly publicKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  private readonly repository = process.env.DATABASE_URL ? new MatchHistoryRepository(process.env.DATABASE_URL) : undefined;
  private readonly queueFile = resolve(process.env.HISTORY_OUTBOX_PATH || ".data/history-outbox.sqlite");
  private readonly verified = new Map<string, { account: VerifiedAccount; recheckAt: number }>();
  private withdrawalCount = 0;
  private db?: DatabaseSync;
  private timer?: NodeJS.Timeout;
  private flushing?: Promise<void>;
  private stopping = false;

  // API를 다시 켰을 때 이전 프로세스의 미전송 경기를 이어서 처리한다.
  onModuleInit() {
    if (existsSync(this.queueFile)) {
      this.openQueue();
      this.flush();
    }
  }

  // 전송 중인 배치가 완료된 뒤 파일을 닫는다.
  async onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    await this.flushing;
    this.db?.close();
    await this.repository?.close();
  }

  // Supabase Auth가 확인한 사용자만 방의 전적 소유자로 연결한다.
  async identify(authorization: string | undefined, { fresh = false } = {}): Promise<VerifiedAccount | null> {
    const token = /^Bearer ([^\s]+)$/i.exec(authorization ?? "")?.[1];
    if (!token) return null;
    const times = tokenTimes(token);
    if (!times || times.expiresAt <= Date.now()) return null;
    const digest = createHash("sha256").update(token).digest("hex");
    const cached = this.verified.get(digest);
    if (!fresh && cached && cached.recheckAt > Date.now()) return cached.account;
    const priorWithdrawals = this.withdrawalCount;
    const response = await this.requestAuthUser(token);
    if (response.status === 401 || response.status === 403) {
      this.verified.delete(digest);
      return null;
    }
    if (!response.ok) throw new ServiceUnavailableException("로그인 정보를 확인할 수 없어요. 잠시 후 다시 시도해 주세요.");
    const user: unknown = await response.json();
    if (!user || typeof user !== "object" || !("id" in user) || typeof user.id !== "string" ||
        ("is_anonymous" in user && user.is_anonymous === true) || times.expiresAt <= Date.now()) return null;
    // 탈퇴 직전에 요청한 인증 응답이 늦게 도착하면 그 계정을 캐시에 복원하지 않는다.
    if (priorWithdrawals !== this.withdrawalCount) return this.identify(authorization, { fresh: true });
    const account = { userId: user.id, ...times };
    // 매 접속 확인마다 Auth를 호출하지 않도록 짧게 재사용하고 토큰 원문은 보관하지 않는다.
    if (this.verified.size >= 1024) this.verified.clear();
    this.verified.set(digest, { account, recheckAt: Math.min(times.expiresAt, Date.now() + 30_000) });
    return account;
  }

  // 매 조회마다 Supabase Auth에서 확인한 계정 ID만 전적 저장소에 전달한다.
  async readHistory(authorization: string | undefined) {
    const account = await this.identify(authorization, { fresh: true });
    if (!account) throw new UnauthorizedException("내 전적을 보려면 로그인해 주세요.");
    if (!this.repository) throw new ServiceUnavailableException("개인 전적 데이터베이스 연결 설정을 확인해 주세요.");
    try {
      return await this.repository.readHistory(account.userId);
    } catch {
      throw new ServiceUnavailableException("내 전적을 불러올 수 없어요. 잠시 후 다시 시도해 주세요.");
    }
  }

  // 토큰을 다시 검증하고 확인 화면의 계정과 일치할 때만 서버가 확인한 계정을 삭제한다.
  async withdrawAccount(authorization: string | undefined, input: unknown) {
    const account = await this.identify(authorization, { fresh: true });
    if (!account) throw new UnauthorizedException("회원 탈퇴를 진행하려면 다시 로그인해 주세요.");
    if (!input || typeof input !== "object" || !("confirmation" in input) || input.confirmation !== "탈퇴" ||
        !("accountId" in input) || typeof input.accountId !== "string" ||
        !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(input.accountId)) {
      throw new BadRequestException("탈퇴할 계정과 확인 문구를 확인해 주세요.");
    }
    if (input.accountId !== account.userId) throw new ConflictException("로그인한 계정이 바뀌었어요. 탈퇴할 계정을 확인해 주세요.");
    const now = Date.now();
    if (account.signedInAt > now || now - account.signedInAt > withdrawalSignInWindow) {
      throw new ForbiddenException("회원 탈퇴를 위해 다시 로그인한 뒤 10분 안에 시도해 주세요.");
    }
    if (!this.repository) throw new ServiceUnavailableException("계정 데이터베이스에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.");
    try {
      await this.sendAccountPending(account.userId, this.repository);
      await this.repository.withdrawAccount(account.userId);
    } catch {
      throw new ServiceUnavailableException("회원 탈퇴를 완료할 수 없어요. 잠시 후 다시 시도해 주세요.");
    }
    this.withdrawalCount++;
    for (const [digest, cached] of this.verified) {
      if (cached.account.userId === account.userId) this.verified.delete(digest);
    }
  }

  // 정산 확정 전에 경기 하나의 모든 계정 결과를 한 행으로 디스크에 커밋한다.
  enqueue(rows: HistoryRow[]) {
    if (!rows.length) return;
    const db = this.openQueue();
    db.prepare("INSERT OR IGNORE INTO pending_matches (room, match, payload) VALUES (?, ?, ?)")
      .run(rows[0].roomId, rows[0].matchNumber, matchResultPayload(rows));
    this.flush();
  }

  // 방 결과 화면에 원격 저장이 아직 남았는지 알려 준다.
  pending(roomId: string, matchNumber: number): boolean {
    return !!this.db?.prepare("SELECT 1 FROM pending_matches WHERE room = ? AND match = ?").get(roomId, matchNumber);
  }

  // 공개 키와 사용자 토큰을 해당 프로젝트의 Auth API에만 전달한다.
  private async requestAuthUser(token: string) {
    if (!this.url || !this.publicKey) throw new ServiceUnavailableException("Supabase 연결 설정을 확인해 주세요.");
    try {
      return await fetch(this.url + "/auth/v1/user", {
        headers: { apikey: this.publicKey, Authorization: "Bearer " + token },
        redirect: "error", signal: AbortSignal.timeout(6000),
      });
    } catch {
      throw new ServiceUnavailableException("Supabase에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.");
    }
  }

  // 게스트만 있는 방은 저장 파일 없이 동작한다.
  private openQueue(): DatabaseSync {
    if (this.db) return this.db;
    mkdirSync(dirname(this.queueFile), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.queueFile);
    db.exec(`PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS pending_matches (
      room TEXT NOT NULL, match INTEGER NOT NULL, payload TEXT NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (room, match))`);
    this.db = db;
    this.timer = setInterval(() => this.flush(), 5000);
    this.timer.unref();
    return db;
  }

  // 탈퇴자의 옛 대기 경기를 먼저 정산해 다른 참가자의 전적과 실패 시 재시도할 원본을 보존한다.
  private async sendAccountPending(userId: string, repository: MatchHistoryRepository) {
    const db = this.db;
    if (!db) return;
    const rows = db.prepare(`SELECT room, match, payload FROM pending_matches
      WHERE EXISTS (SELECT 1 FROM json_each(payload) WHERE json_extract(value, '$.user_id') = ?)`).all(userId);
    const remove = db.prepare("DELETE FROM pending_matches WHERE room = ? AND match = ? AND payload = ?");
    for (const row of rows) {
      await repository.recordMatch(String(row.payload));
      remove.run(row.room, row.match, row.payload);
    }
  }

  // 한 프로세스에서 한 번에 한 작업자가 전송하고 DB 응답 유실 시 같은 배치를 재시도한다.
  private flush() {
    if (this.stopping || this.flushing || !this.db || !this.repository) return;
    this.flushing = this.sendPending(this.db, this.repository)
      .catch(() => this.log.warn("개인 전적 전송 대기열을 다시 확인합니다."))
      .finally(() => { this.flushing = undefined; });
  }

  // DB 함수가 탈퇴자를 제외한 참가자의 결과를 한 번에 저장한다. 유일 키로 이미 반영된 재시도를 흡수한다.
  private async sendPending(db: DatabaseSync, repository: MatchHistoryRepository) {
    const rows = db.prepare("SELECT room, match, payload FROM pending_matches WHERE retry_at <= ? ORDER BY rowid LIMIT 20")
      .all(Date.now());
    for (const row of rows) {
      if (this.stopping) return;
      try {
        await repository.recordMatch(String(row.payload));
        db.prepare("DELETE FROM pending_matches WHERE room = ? AND match = ?").run(row.room, row.match);
      } catch {
        db.prepare("UPDATE pending_matches SET retry_at = ? WHERE room = ? AND match = ?").run(Date.now() + 30_000, row.room, row.match);
        this.log.warn("개인 전적 저장을 재시도합니다. 데이터베이스 연결과 마이그레이션을 확인해 주세요.");
      }
    }
  }
}
