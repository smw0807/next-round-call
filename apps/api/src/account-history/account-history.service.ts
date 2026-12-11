import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Injectable, Logger, ServiceUnavailableException, UnauthorizedException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";

export type HistoryRow = {
  roomId: string; matchNumber: number; gameId: string; finishedAt: string;
  userId: string; won: boolean; score: number;
};
type VerifiedAccount = { userId: string; expiresAt: number };

/** 검증된 토큰에서 방의 계정 연결이 만료되는 시각만 읽는다. @example tokenExpiry(accessToken) */
const tokenExpiry = (token: string): number => {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return Number.isSafeInteger(exp) ? exp * 1000 : 0;
  } catch {
    return 0;
  }
};

@Injectable()
export class AccountHistoryService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(AccountHistoryService.name);
  private readonly url = process.env.SUPABASE_URL?.replace(/\/$/, "");
  private readonly publicKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  private readonly secret = process.env.SUPABASE_SECRET_KEY;
  private readonly queueFile = resolve(process.env.HISTORY_OUTBOX_PATH || ".data/history-outbox.sqlite");
  private readonly verified = new Map<string, { account: VerifiedAccount; recheckAt: number }>();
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
  }

  // Supabase Auth가 확인한 사용자만 방의 전적 소유자로 연결한다.
  async identify(authorization: string | undefined): Promise<VerifiedAccount | null> {
    const token = /^Bearer ([^\s]+)$/i.exec(authorization ?? "")?.[1];
    if (!token) return null;
    const expiresAt = tokenExpiry(token);
    if (expiresAt <= Date.now()) return null;
    const digest = createHash("sha256").update(token).digest("hex");
    const cached = this.verified.get(digest);
    if (cached && cached.recheckAt > Date.now()) return cached.account;
    const response = await this.userRequest("/auth/v1/user", token);
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new ServiceUnavailableException("로그인 정보를 확인할 수 없어요. 잠시 후 다시 시도해 주세요.");
    const user: unknown = await response.json();
    if (!user || typeof user !== "object" || !("id" in user) || typeof user.id !== "string" ||
        ("is_anonymous" in user && user.is_anonymous === true) || expiresAt <= Date.now()) return null;
    const account = { userId: user.id, expiresAt };
    // 매 접속 확인마다 Auth를 호출하지 않도록 짧게 재사용하고 토큰 원문은 보관하지 않는다.
    if (this.verified.size >= 1024) this.verified.clear();
    this.verified.set(digest, { account, recheckAt: Math.min(expiresAt, Date.now() + 30_000) });
    return account;
  }

  // 사용자 JWT로 호출해 API와 DB 양쪽에서 조회 범위를 본인으로 제한한다.
  async readHistory(authorization: string | undefined) {
    if (!authorization || !await this.identify(authorization)) throw new UnauthorizedException("내 전적을 보려면 로그인해 주세요.");
    const response = await this.userRequest("/rest/v1/rpc/my_game_history", authorization.slice(7), "POST");
    if (response.status === 401) throw new UnauthorizedException("다시 로그인해 주세요.");
    if (!response.ok) throw new ServiceUnavailableException("내 전적을 불러올 수 없어요. 잠시 후 다시 시도해 주세요.");
    return response.json();
  }

  // 정산 확정 전에 경기 하나의 모든 계정 결과를 한 행으로 디스크에 커밋한다.
  enqueue(rows: HistoryRow[]) {
    if (!rows.length) return;
    const payload = rows.map(row => ({
      user_id: row.userId, room_id: row.roomId, match_number: row.matchNumber,
      game_id: row.gameId, finished_at: row.finishedAt, won: row.won, score: row.score,
    }));
    const db = this.openQueue();
    db.prepare("INSERT OR IGNORE INTO pending_matches (room, match, payload) VALUES (?, ?, ?)")
      .run(rows[0].roomId, rows[0].matchNumber, JSON.stringify(payload));
    this.flush();
  }

  // 방 결과 화면에 원격 저장이 아직 남았는지 알려 준다.
  pending(roomId: string, matchNumber: number): boolean {
    return !!this.db?.prepare("SELECT 1 FROM pending_matches WHERE room = ? AND match = ?").get(roomId, matchNumber);
  }

  // 공개 키와 사용자 토큰은 이 프로젝트의 고정된 Auth/Data API에만 전달한다.
  private async userRequest(path: string, token: string, method = "GET") {
    if (!this.url || !this.publicKey) throw new ServiceUnavailableException("Supabase 연결 설정을 확인해 주세요.");
    try {
      return await fetch(this.url + path, {
        method, headers: { apikey: this.publicKey, Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: method === "POST" ? "{}" : undefined, redirect: "error", signal: AbortSignal.timeout(6000),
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
    db.exec(`CREATE TABLE IF NOT EXISTS pending_matches (
      room TEXT NOT NULL, match INTEGER NOT NULL, payload TEXT NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (room, match))`);
    this.db = db;
    this.timer = setInterval(() => this.flush(), 5000);
    this.timer.unref();
    return db;
  }

  // 한 프로세스에서 한 번에 한 작업자가 전송하고 DB 응답 유실 시 같은 배치를 재시도한다.
  private flush() {
    if (this.stopping || this.flushing || !this.db || !this.secret || !this.url) return;
    this.flushing = this.sendPending(this.db, this.url, this.secret)
      .catch(() => this.log.warn("개인 전적 전송 대기열을 다시 확인합니다."))
      .finally(() => { this.flushing = undefined; });
  }

  // DB 함수가 탈퇴자를 제외한 참가자의 결과를 한 번에 저장한다. 유일 키로 이미 반영된 재시도를 흡수한다.
  private async sendPending(db: DatabaseSync, url: string, secret: string) {
    const rows = db.prepare("SELECT room, match, payload FROM pending_matches WHERE retry_at <= ? ORDER BY rowid LIMIT 20")
      .all(Date.now());
    for (const row of rows) {
      if (this.stopping) return;
      try {
        const response = await fetch(url + "/rest/v1/rpc/record_match_results", {
          method: "POST", headers: {
            apikey: secret, ...(secret.startsWith("eyJ") && { Authorization: "Bearer " + secret }),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ results: JSON.parse(String(row.payload)) }), redirect: "error", signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw new Error("전적 저장 실패");
        db.prepare("DELETE FROM pending_matches WHERE room = ? AND match = ?").run(row.room, row.match);
      } catch {
        db.prepare("UPDATE pending_matches SET retry_at = ? WHERE room = ? AND match = ?").run(Date.now() + 30_000, row.room, row.match);
        this.log.warn("개인 전적 저장을 재시도합니다. Supabase 연결, 서버 키, 마이그레이션을 확인해 주세요.");
      }
    }
  }
}
