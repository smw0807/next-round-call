import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { NestFactory } from "@nestjs/core";
import { AccountHistoryModule } from "../dist/account-history/account-history.module.js";
import { AccountHistoryService } from "../dist/account-history/account-history.service.js";
import { MatchHistoryRepository } from "../dist/account-history/match-history.repository.js";

// 실제 HTTP 경계와 SQLite를 사용하고 Auth 검증 응답과 Postgres만 대체한다.
test("본인 탈퇴는 최근 로그인과 계정 확인 후에만 실행하며 보류 중인 경기의 타인 전적을 보존한다", async t => {
  const folder = await mkdtemp(join(tmpdir(), "withdraw-account-"));
  const queueFile = join(folder, "outbox.sqlite");
  process.env.HISTORY_OUTBOX_PATH = queueFile;
  process.env.DATABASE_URL = "postgresql://127.0.0.1/unused";
  const queue = new DatabaseSync(queueFile);
  queue.exec(`CREATE TABLE pending_matches (room TEXT, match INTEGER, payload TEXT, retry_at INTEGER, PRIMARY KEY (room, match))`);
  const app = await NestFactory.create(AccountHistoryModule, { logger: false });
  t.after(async () => {
    await app.close();
    queue.close();
    await rm(folder, { recursive: true, force: true });
  });
  await app.listen(0, "127.0.0.1");
  const service = app.get(AccountHistoryService);
  const owner = randomUUID(), other = randomUUID();
  const users = new Map();
  const now = Math.floor(Date.now() / 1000);
  const issue = (id, amr, anonymous = false) => {
    const claims = { sub: id, exp: now + 3600, iat: now, amr, jti: randomUUID() };
    const token = "test." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".test";
    users.set(token, { id, is_anonymous: anonymous });
    return token;
  };
  const auth = t.mock.method(service, "requestAuthUser", async token =>
    users.has(token) ? Response.json(users.get(token)) : new Response(null, { status: 403 }));
  const withdrawn = t.mock.method(MatchHistoryRepository.prototype, "withdrawAccount", async () => {});
  const recorded = t.mock.method(MatchHistoryRepository.prototype, "recordMatch", async () => {});
  const endpoint = await app.getUrl() + "/me/account";
  const request = (token, accountId = owner, confirmation = "탈퇴", type = "application/json") => fetch(endpoint, {
    method: "DELETE", headers: { "Content-Type": type, ...(token && { Authorization: "Bearer " + token }) },
    body: JSON.stringify({ accountId, confirmation }),
  });
  const password = [{ method: "password", timestamp: now }];
  const ownerToken = issue(owner, password);
  const googleToken = issue(owner, [{ method: "oauth", timestamp: now }]);
  assert.equal((await request()).status, 401);
  assert.equal((await request(issue(owner, password, true))).status, 401);
  assert.equal((await request(ownerToken, owner, "탈퇴", "text/plain")).status, 415);
  assert.equal((await request(ownerToken, owner, "")).status, 400);
  assert.equal((await request(ownerToken, other)).status, 409);
  for (const amr of [
    [], [null, { method: "password", timestamp: String(now) }], [{ method: "password", timestamp: now + 3600 }],
    [{ method: "password", timestamp: now - 601 }, { method: "token_refresh", timestamp: now }],
    [{ method: "recovery", timestamp: now }],
  ]) assert.equal((await request(issue(owner, amr))).status, 403);
  const revoked = issue(owner, password);
  assert.equal((await service.identify("Bearer " + revoked)).userId, owner);
  users.delete(revoked);
  assert.equal((await request(revoked)).status, 401);
  assert.equal(withdrawn.mock.callCount(), 0);

  const payload = JSON.stringify([{ user_id: owner }, { user_id: other }]);
  const insert = queue.prepare("INSERT INTO pending_matches VALUES (?, 1, ?, ?)");
  insert.run("mixed", payload, Date.now() + 60_000);
  insert.run("other", JSON.stringify([{ user_id: other }]), Date.now() + 60_000);
  recorded.mock.mockImplementationOnce(async () => { throw new Error("전송 실패"); });
  assert.equal((await request(ownerToken)).status, 503);
  assert.equal(service.pending("mixed", 1), true);
  assert.equal(withdrawn.mock.callCount(), 0);
  withdrawn.mock.mockImplementationOnce(async () => { throw new Error("삭제 실패"); });
  assert.equal((await request(ownerToken)).status, 503);
  assert.deepEqual(recorded.mock.calls.at(-1).arguments, [payload]);
  assert.equal(service.pending("mixed", 1), false, "두 참가자 모두 정산한 경기는 재전송하지 않는다.");
  assert.equal(service.pending("other", 1), true);
  const slowToken = issue(owner, password);
  const delayed = Promise.withResolvers();
  auth.mock.mockImplementationOnce(() => delayed.promise);
  const earlierVerification = service.identify("Bearer " + slowToken);
  const done = await request(googleToken);
  assert.equal(done.status, 204);
  assert.equal(await done.text(), "");
  assert.deepEqual(withdrawn.mock.calls.at(-1).arguments, [owner]);
  assert.equal(recorded.mock.callCount(), 2);
  users.delete(ownerToken);
  users.delete(googleToken);
  users.delete(slowToken);
  delayed.resolve(Response.json({ id: owner }));
  assert.equal(await earlierVerification, null, "탈퇴 전 Auth 응답도 뒤늦게 계정을 다시 연결하지 않는다.");
  assert.equal(await service.identify("Bearer " + ownerToken), null, "다른 기기에 캐시된 인증도 비운다.");
  assert.equal((await request(googleToken)).status, 401);
});
