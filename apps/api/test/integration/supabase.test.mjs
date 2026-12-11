import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../../dist/app.module.js";
import { AccountHistoryService } from "../../dist/account-history/account-history.service.js";

// 전용 로컬 Supabase에 두 계정을 만들어 실제 Auth, Postgres, RLS와 미전송 결과 복구를 검증한다.
test("두 계정의 개인 전적을 격리하고 서버 재시작 후 경기당 한 번만 정산한다", async (t) => {
  const { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: publicKey, SUPABASE_SECRET_KEY: secret } = process.env;
  assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname), "로컬 Supabase URL이 필요합니다.");
  assert.ok(publicKey && secret, "로컬 공개 키와 서버 키가 필요합니다.");
  const folder = await mkdtemp(join(tmpdir(), "room-history-"));
  process.env.HISTORY_OUTBOX_PATH = join(folder, "pending.sqlite");
  const adminHeaders = { apikey: secret, "Content-Type": "application/json", ...(secret.startsWith("eyJ") && { Authorization: "Bearer " + secret }) };
  const accounts = [];
  let app;
  t.after(async () => {
    await app?.close();
    for (const { id } of accounts) await fetch(url + "/auth/v1/admin/users/" + id, { method: "DELETE", headers: adminHeaders });
    await rm(folder, { recursive: true, force: true });
  });
  for (let i = 0; i < 2; i++) {
    const email = randomUUID() + "@example.test", password = randomUUID();
    const created = await fetch(url + "/auth/v1/admin/users", {
      method: "POST", headers: adminHeaders, body: JSON.stringify({ email, password, email_confirm: true }),
    });
    assert.ok(created.ok, "테스트 계정 생성 " + created.status);
    const { id } = await created.json();
    const signedIn = await fetch(url + "/auth/v1/token?grant_type=password", {
      method: "POST", headers: { apikey: publicKey, "Content-Type": "application/json" }, body: JSON.stringify({ email, password }),
    });
    assert.equal(signedIn.status, 200);
    accounts.push({ id, token: (await signedIn.json()).access_token });
  }
  // 원격 쓰기를 아직 할 수 없는 상태로 종료한 뒤 서버 키를 공급하고 다시 시작한다.
  delete process.env.SUPABASE_SECRET_KEY;
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  const firstService = app.get(AccountHistoryService);
  const roomId = randomUUID(), finishedAt = new Date().toISOString();
  const rows = accounts.map((user, i) => ({ roomId, finishedAt, matchNumber: 1, userId: user.id, gameId: "liar", won: i === 0, score: i === 0 ? 3 : 0 }));
  firstService.enqueue(rows);
  firstService.enqueue(rows);
  assert.equal(firstService.pending(roomId, 1), true);
  await app.close();
  process.env.SUPABASE_SECRET_KEY = secret;
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  const service = app.get(AccountHistoryService);
  const waitStored = async number => {
    for (let i = 0; i < 200 && service.pending(roomId, number); i++) await delay(50);
    assert.equal(service.pending(roomId, number), false, "미전송 경기 " + number);
  };
  await waitStored(1);
  service.enqueue(rows);
  await waitStored(1);
  service.enqueue([{ ...rows[0], gameId: "test-game", matchNumber: 2, won: false, score: 2 }]);
  await waitStored(2);
  const endpoint = await app.getUrl() + "/me/history";
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { headers: { Authorization: "Bearer invalid" } })).status, 401);
  const table = url + "/rest/v1/account_match_results";
  const anonymous = await fetch(table + "?select=room_id", { headers: { apikey: publicKey } });
  assert.equal(anonymous.status, 401);
  for (const [index, user] of accounts.entries()) {
    const headers = { apikey: publicKey, Authorization: "Bearer " + user.token };
    const reply = await fetch(endpoint, { headers });
    assert.equal(reply.status, 200);
    const history = await reply.json();
    assert.deepEqual(history.byGame.find(game => game.gameId === "liar"), { gameId: "liar", played: 1, wins: index === 0 ? 1 : 0, losses: index === 0 ? 0 : 1 });
    assert.equal(history.recent.length, index === 0 ? 2 : 1);
    assert.equal(history.recent.find(game => game.gameId === "liar").score, rows[index].score);
    const other = accounts[1 - index];
    const otherRows = await fetch(table + "?user_id=eq." + other.id, { headers });
    assert.equal(otherRows.status, 200);
    assert.deepEqual(await otherRows.json(), []);
    const refused = await fetch(table, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: user.id, room_id: roomId, match_number: 99, game_id: "liar", finished_at: finishedAt, won: true, score: 3 }),
    });
    assert.equal(refused.status, 403);
    const refusedRpc = await fetch(url + "/rest/v1/rpc/record_match_results", {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: '{"results":[]}',
    });
    assert.equal(refusedRpc.status, 403);
  }
  // 같은 경기의 한 계정이 저장 전에 탈퇴해도 나머지 사용자의 전적은 남는다.
  const removed = await fetch(url + "/auth/v1/admin/users/" + accounts[1].id, { method: "DELETE", headers: adminHeaders });
  assert.ok(removed.ok);
  service.enqueue(rows.map(row => ({ ...row, matchNumber: 3 })));
  await waitStored(3);
  const remaining = await fetch(endpoint, { headers: { Authorization: "Bearer " + accounts[0].token } });
  assert.equal(remaining.status, 200);
  assert.deepEqual((await remaining.json()).byGame.find(game => game.gameId === "liar"),
    { gameId: "liar", played: 2, wins: 2, losses: 0 });
});
