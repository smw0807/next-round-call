import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../dist/generated/prisma/client.js";
import { historyDatabaseUrl } from "../../dist/account-history/history-database-url.js";

// 운영 진입점으로 독립 API를 띄운다. 재시작은 종료 훅이 실행되지 않는 강제 종료로 시험한다.
const startApi = async (directory, databaseUrl) => {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL("../../dist/main.js", import.meta.url))], {
    cwd: directory, stdio: "ignore",
    env: { ...process.env, DATABASE_URL: databaseUrl, HOST: "127.0.0.1", PORT: String(port),
      HISTORY_OUTBOX_PATH: join(directory, "outbox.sqlite") },
  });
  const closed = once(child, "exit");
  const stop = async () => { child.kill("SIGKILL"); await closed; };
  try {
    for (let i = 0; i < 120; i++) {
      assert.ok(child.exitCode === null && child.signalCode === null, "검증용 API가 시작 도중 종료됐습니다.");
      const health = await fetch(origin + "/health").catch(() => null);
      if (health?.ok) return { origin, stop };
      await delay(100);
    }
    throw new Error("검증용 API 시작 시간 초과");
  } catch (error) {
    await stop();
    throw error;
  }
};

test("강제 재시작 후 게스트와 순위를 복구하고 미완료 판에는 점수를 주지 않는다", async t => {
  const databaseUrl = process.env.ROOM_TEST_DATABASE_URL;
  assert.ok(databaseUrl, "마이그레이션을 적용한 검증 DB의 ROOM_TEST_DATABASE_URL을 지정해 주세요.");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: historyDatabaseUrl(databaseUrl) }) });
  const directory = await mkdtemp(join(tmpdir(), "nrc-room-restart-"));
  let server;
  let roomId;
  const digests = [];
  t.after(async () => {
    try {
      await server?.stop();
      if (roomId) await db.storedRoom.deleteMany({ where: { id: roomId } });
      if (digests.length) await db.guestSession.deleteMany({ where: { digest: { in: digests } } });
    } finally {
      await db.$disconnect();
      await rm(directory, { recursive: true, force: true });
    }
  });
  const restart = async () => {
    await server?.stop();
    server = await startApi(directory, databaseUrl);
  };
  const request = (path, cookie, body) => fetch(server.origin + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(cookie && { cookie }) },
    body: JSON.stringify(body),
  });
  const issueGuest = async () => {
    const response = await request("/guest-session", undefined, {});
    assert.equal(response.status, 204);
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie?.startsWith("nrc_guest="), "게스트 쿠키를 발급해야 합니다.");
    digests.push(createHash("sha256").update(cookie.slice("nrc_guest=".length)).digest("hex"));
    return cookie;
  };
  await restart();
  const host = await issueGuest();
  const guest = await issueGuest();
  const outsider = await issueGuest();
  const created = await request("/rooms", host, { nickname: "검증방장" });
  assert.equal(created.status, 201);
  const initial = await created.json();
  roomId = initial.roomId;
  const path = "/rooms/" + roomId;
  const read = async (suffix, cookie, input) => {
    const response = await request(path + suffix, cookie, input);
    assert.equal(response.status, 200, suffix || "방 조회");
    return response.json();
  };
  const online = cookie => read("/presence", cookie, { connectionId: randomBytes(16).toString("hex") });
  const select = state => read("/games", host, { gameId: "baskin-31", expectedRevision: state.gameRevision });
  const turns = game => "/games/" + game.roundId + "/actions";
  // 두 명이 3개씩 부르면 31은 첫 번째 참가자 차례다.
  const finishRound = async game => {
    const suffix = turns(game);
    for (let turn = 0; turn < 10; turn++) {
      await read(suffix, turn % 2 === 0 ? host : guest, { type: "say", expectedLastNumber: turn * 3, count: 3 });
    }
    const results = await Promise.all([1, 2].map(() => request(path + suffix, host, {
      type: "say", expectedLastNumber: 30, count: 1,
    })));
    assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
    return read("", guest);
  };
  const joins = await Promise.all([1, 2].map(() => read("/join", guest, { nickname: "검증친구" })));
  const guestId = joins[0].viewerId;
  assert.equal(joins[1].viewerId, guestId);
  const waiting = await read("/target-score", host, { targetScore: 2, expectedRevision: initial.gameRevision });
  await restart();
  for (const cookie of [host, guest]) {
    const response = await request("/guest-session", cookie, {});
    assert.equal(response.status, 204);
    assert.ok(!response.headers.has("set-cookie"), "재시작해도 같은 세션의 쿠키를 유지해야 합니다.");
  }
  assert.equal((await request(path, outsider)).status, 403);
  assert.equal((await request(path)).status, 403);
  // 친구가 먼저 재접속해도 방장의 복귀 유예 동안은 권한을 가져가지 않는다.
  assert.equal((await online(guest)).viewerId, guestId);
  const afterRestart = await online(host);
  assert.equal(afterRestart.viewerId, initial.viewerId);
  assert.equal(afterRestart.phase, "waiting");
  assert.equal(afterRestart.targetScore, waiting.targetScore);
  const rejoined = await read("/join", guest, { nickname: "다른닉네임" });
  assert.deepEqual(rejoined.participants, [
    { id: initial.viewerId, nickname: "검증방장", isHost: true }, { id: guestId, nickname: "검증친구", isHost: false },
  ]);
  assert.equal((await request(path + "/start", guest, {})).status, 403);
  const started = await read("/start", host, { expectedRevision: rejoined.gameRevision });
  const first = await finishRound((await select(started)).game);
  assert.equal(first.phase, "playing");
  assert.equal(first.leaderboard.find(row => row.id === guestId).score, 1);
  const incomplete = await select(first);
  await read(turns(incomplete.game), host, { type: "say", expectedLastNumber: 0, count: 1 });
  await restart();
  await online(host);
  const resumed = await online(guest);
  assert.equal(resumed.matchNumber, 1);
  assert.equal(resumed.matchGameId, "baskin-31");
  assert.equal(resumed.game, null);
  assert.deepEqual(resumed.leaderboard, first.leaderboard);
  assert.deepEqual(resumed.matchLeaderboard, first.matchLeaderboard);
  assert.equal((await request(path + turns(incomplete.game), guest, { type: "say", expectedLastNumber: 1, count: 2 })).status, 409);
  const finished = await finishRound((await select(resumed)).game);
  assert.equal(finished.phase, "finished");
  assert.deepEqual(finished.finalWinnerIds, [guestId]);
  assert.equal(finished.matchHistory.length, 1);
  assert.equal(finished.leaderboard.find(row => row.id === guestId).score, 2);
  await restart();
  await online(host);
  const restored = await online(guest);
  assert.equal(restored.phase, "finished");
  assert.deepEqual(restored.matchHistory, finished.matchHistory);
  assert.deepEqual(restored.leaderboard, finished.leaderboard);
  assert.deepEqual(restored.finalWinnerIds, finished.finalWinnerIds);
  const rematch = await read("/matches", host, {
    gameId: "one-more-card", targetScore: 3, expectedRevision: restored.gameRevision,
  });
  assert.equal(rematch.matchNumber, 2);
  assert.equal(rematch.game.kind, "one-more-card");
  assert.deepEqual(rematch.leaderboard, finished.leaderboard);
  assert.ok(rematch.matchLeaderboard.every(row => row.score === 0));
  assert.equal(await db.guestSession.count({ where: { digest: { in: digests } } }), 3);
  const record = await db.storedRoom.findUniqueOrThrow({ where: { id: roomId } });
  for (const cookie of [host, guest, outsider]) {
    assert.ok(!record.state.includes(cookie.slice("nrc_guest=".length)), "저장 데이터에 세션 토큰 원문이 있습니다.");
  }
});
