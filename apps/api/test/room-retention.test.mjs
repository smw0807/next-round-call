import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoom, request, startGuest } from "./room-client.mjs";
import { RoomsService } from "../dist/rooms/rooms.service.js";
import { GuestSessionsService } from "../dist/guest-sessions/guest-sessions.service.js";
import { roomRetentionMs, unusedSessionRetentionMs } from "../dist/rooms/room-retention.js";

test("미사용 쿠키의 유효 확인은 발급 후 24시간 기한을 연장하지 않는다", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const guest = await startGuest();
  now += unusedSessionRetentionMs - 1;
  const before = await request("/guest-session", guest, {});
  assert.equal(before.status, 204);
  assert.equal(before.headers.get("set-cookie"), null);
  now++;
  assert.equal((await request("/rooms", guest, { nickname: "만료" })).status, 403);
  const renewed = await request("/guest-session", guest, {});
  assert.equal(renewed.status, 204);
  assert.ok(renewed.headers.has("set-cookie"));
});

test("입장과 게임 시작은 7일을 연장하며 폴링·조회·입장 재시도는 만료를 늦추지 않는다", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const host = await startGuest();
  const first = await createRoom(host);
  const path = "/rooms/" + first.roomId;
  now += roomRetentionMs - 1;
  const friend = await startGuest();
  assert.equal((await request(path + "/join", friend, { nickname: "친구" })).status, 200);
  now += roomRetentionMs - 1;
  // 방장이 떠난 사이 다시 접속한 기존 참여자가 인계받는다.
  assert.equal((await request(path + "/presence", host, { connectionId: "a".repeat(32) })).status, 200);
  assert.equal((await request(path + "/start", host, {})).status, 200);
  now += roomRetentionMs - 1;
  assert.equal((await request(path, host)).status, 200);
  assert.equal((await request(path + "/presence", host, { connectionId: "b".repeat(32) })).status, 200);
  assert.equal((await request(path + "/join", friend, { nickname: "친구" })).status, 200);
  now++;
  assert.equal((await request(path, host)).status, 404);
  assert.equal((await request("/rooms", friend, { nickname: "친구" })).status, 403);
});

test("한 방이 만료되어도 다른 방에 복귀할 수 있는 세션은 마지막 방까지 유지한다", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const guest = await startGuest();
  const first = await createRoom(guest);
  now += 2 * unusedSessionRetentionMs;
  const second = await createRoom(guest);
  now += roomRetentionMs - 2 * unusedSessionRetentionMs;
  assert.equal((await request("/rooms/" + first.roomId, guest)).status, 404);
  assert.equal((await request("/rooms/" + second.roomId, guest)).status, 200);
  now += 2 * unusedSessionRetentionMs;
  assert.equal((await request("/rooms/" + second.roomId, guest)).status, 404);
  assert.equal((await request("/rooms", guest, { nickname: "만료" })).status, 403);
});

test("요청이 없는 동안에도 주기 작업이 메모리 방과 미사용·참여 세션을 삭제한다", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const sessions = new GuestSessionsService({ enabled: false });
  const rooms = new RoomsService({}, undefined, sessions);
  t.after(() => rooms.onModuleDestroy());
  rooms.onApplicationBootstrap();
  const usedCookie = await sessions.issueCookie();
  const unusedCookie = await sessions.issueCookie();
  const used = await sessions.require(usedCookie);
  const unused = await sessions.require(unusedCookie);
  const { roomId } = await rooms.create(used, "친구");
  t.mock.timers.tick(unusedSessionRetentionMs);
  assert.ok(!sessions.localExpirations.has(unused));
  assert.ok(sessions.localExpirations.has(used));
  t.mock.timers.tick(roomRetentionMs - unusedSessionRetentionMs);
  assert.ok(!rooms.rooms.has(roomId));
  assert.ok(!sessions.localExpirations.has(used));
});
