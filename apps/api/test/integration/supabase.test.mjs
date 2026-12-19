import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../../dist/app.module.js";
import { AccountHistoryService } from "../../dist/account-history/account-history.service.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../dist/generated/prisma/client.js";
import { RoomStorage } from "../../dist/room-storage/room-storage.js";

import { isLocalEndpoint } from "./local-endpoint.mjs";

/** 전환 전 서버의 저장 형식으로 미전송 경기를 넣는다. @example addLegacyMatch(file, result) */
const addLegacyMatch = (file, result) => {
  const db = new DatabaseSync(file);
  try {
    db.prepare("INSERT INTO pending_matches (room, match, payload) VALUES (?, ?, ?)")
      .run(result.room_id, result.match_number, JSON.stringify([result]));
  } finally {
    db.close();
  }
};

// 전용 로컬 Supabase에 두 계정을 만들어 실제 Auth, Prisma, RLS와 미전송 결과 복구를 검증한다.
test("두 계정의 개인 전적을 격리하고 서버 재시작 후 경기당 한 번만 정산한다", async (t) => {
  const { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: publicKey, SUPABASE_SECRET_KEY: secret, DATABASE_URL: databaseUrl } = process.env;
  assert.ok(isLocalEndpoint(url, ["http:", "https:"]), "로컬 Supabase URL이 필요합니다.");
  assert.ok(isLocalEndpoint(databaseUrl, ["postgres:", "postgresql:"]), "로컬 Supabase Postgres의 DATABASE_URL이 필요합니다.");
  assert.ok(publicKey && secret, "로컬 공개 키와 서버 키가 필요합니다.");
  const folder = await mkdtemp(join(tmpdir(), "room-history-"));
  const queueFile = join(folder, "pending.sqlite");
  process.env.HISTORY_OUTBOX_PATH = queueFile;
  const adminHeaders = { apikey: secret, "Content-Type": "application/json", ...(secret.startsWith("eyJ") && { Authorization: "Bearer " + secret }) };
  const accounts = [];
  const activeIds = new Set();
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  const testRoomIds = [];
  const guestDigests = [];
  let app;
  t.after(async () => {
    await app?.close();
    try {
      await db.storedRoom.deleteMany({ where: { id: { in: testRoomIds } } });
      await db.guestSession.deleteMany({ where: { digest: { in: guestDigests } } });
    } finally {
      await db.$disconnect();
    }
    for (const id of activeIds) await fetch(url + "/auth/v1/admin/users/" + id, { method: "DELETE", headers: adminHeaders });
    await rm(folder, { recursive: true, force: true });
  });
  for (let i = 0; i < 2; i++) {
    const email = randomUUID() + "@example.test", password = randomUUID();
    const created = await fetch(url + "/auth/v1/admin/users", {
      method: "POST", headers: adminHeaders, body: JSON.stringify({ email, password, email_confirm: true }),
    });
    assert.ok(created.ok, "테스트 계정 생성 " + created.status);
    const { id } = await created.json();
    activeIds.add(id);
    const signedIn = await fetch(url + "/auth/v1/token?grant_type=password", {
      method: "POST", headers: { apikey: publicKey, "Content-Type": "application/json" }, body: JSON.stringify({ email, password }),
    });
    assert.equal(signedIn.status, 200);
    const session = await signedIn.json();
    accounts.push({ id, token: session.access_token, refreshToken: session.refresh_token });
  }
  // 앱은 Auth 관리자 키 없이 동작한다. 아직 DB 주소가 없으면 조회는 일시 실패하고 정산은 로컬에 보존한다.
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.DATABASE_URL;
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  const firstService = app.get(AccountHistoryService);
  const roomId = randomUUID(), finishedAt = new Date().toISOString();
  const rows = accounts.map((user, i) => ({ roomId, finishedAt, matchNumber: 1, userId: user.id, gameId: "liar", won: i === 0, score: i === 0 ? 3 : 0 }));
  firstService.enqueue(rows);
  firstService.enqueue(rows);
  assert.equal(firstService.pending(roomId, 1), true);
  const offlineHistory = await fetch(await app.getUrl() + "/me/history", {
    headers: { Authorization: "Bearer " + accounts[0].token },
  });
  assert.equal(offlineHistory.status, 503);
  await app.close();
  addLegacyMatch(queueFile, {
    user_id: accounts[0].id, room_id: roomId, match_number: 2, game_id: "test-game",
    finished_at: finishedAt, won: false, score: 2,
  });
  process.env.DATABASE_URL = databaseUrl;
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  let service = app.get(AccountHistoryService);
  const waitStored = async (number, room = roomId) => {
    for (let i = 0; i < 400 && service.pending(room, number); i++) await delay(50);
    assert.equal(service.pending(room, number), false, "미전송 경기 " + number);
  };
  await waitStored(1);
  await waitStored(2);
  service.enqueue(rows);
  await waitStored(1);
  let endpoint = await app.getUrl() + "/me/history";
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { headers: { Authorization: "Bearer invalid" } })).status, 401);
  const table = url + "/rest/v1/account_match_results";
  const anonymous = await fetch(table + "?select=room_id", { headers: { apikey: publicKey } });
  assert.equal(anonymous.status, 401);
  // 방 참가자가 로그인해도 Data API로 원본 방 상태나 게스트 식별자를 직접 가져올 수 없다.
  for (const name of ["stored_rooms", "guest_sessions"]) {
    const path = url + "/rest/v1/" + name + "?limit=0";
    assert.equal((await fetch(path, { headers: { apikey: publicKey } })).status, 401);
    const headers = { apikey: publicKey, Authorization: "Bearer " + accounts[0].token };
    assert.equal((await fetch(path, { headers })).status, 403);
  }
  for (const [index, user] of accounts.entries()) {
    const headers = { apikey: publicKey, Authorization: "Bearer " + user.token };
    const other = accounts[1 - index];
    const reply = await fetch(endpoint + "?userId=" + other.id, { headers });
    assert.equal(reply.status, 200);
    const history = await reply.json();
    assert.deepEqual(history.byGame.find(game => game.gameId === "liar"), { gameId: "liar", played: 1, wins: index === 0 ? 1 : 0, losses: index === 0 ? 0 : 1 });
    assert.equal(history.recent.length, index === 0 ? 2 : 1);
    assert.equal(history.recent.find(game => game.gameId === "liar").score, rows[index].score);
    if (index === 0) {
      assert.deepEqual(history.byGame.find(game => game.gameId === "test-game"), { gameId: "test-game", played: 1, wins: 0, losses: 1 });
    }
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
  // 같은 시각에 끝난 두 방에서 17경기씩 치렀을 때 최근 30건의 순서와 전체 34건 집계를 함께 검증한다.
  const roomIds = [randomUUID(), randomUUID()].sort();
  const later = new Date(Date.parse(finishedAt) + 1000).toISOString();
  for (const room of roomIds) {
    for (let number = 1; number <= 17; number++) {
      service.enqueue([{
        ...rows[1], roomId: room, gameId: "ranking-test", matchNumber: number, finishedAt: later,
        won: number % 2 === 0, score: Number.MAX_SAFE_INTEGER,
      }]);
    }
  }
  for (const room of roomIds) await waitStored(17, room);
  const recent = await fetch(endpoint, { headers: { Authorization: "Bearer " + accounts[1].token } });
  assert.equal(recent.status, 200);
  const ranked = await recent.json();
  const expected = roomIds.flatMap(room => Array.from({ length: 17 }, (_, i) => [room, 17 - i]));
  assert.deepEqual(ranked.recent.map(row => [row.roomId, row.matchNumber]), expected.slice(0, 30));
  assert.equal(ranked.recent[0].score, Number.MAX_SAFE_INTEGER);
  assert.deepEqual(ranked.byGame, [
    { gameId: "liar", played: 1, wins: 0, losses: 1 },
    { gameId: "ranking-test", played: 34, wins: 16, losses: 18 },
  ]);
  let origin = await app.getUrl();
  const players = [];
  // 실제 게스트 쿠키와 로그인 토큰을 별도로 발급해 같은 방에서 비회원과 함께 플레이한다.
  for (const [index, nickname] of ["가", "나", "손님"].entries()) {
    const issued = await fetch(origin + "/guest-session", { method: "POST" });
    assert.equal(issued.status, 204);
    const cookie = issued.headers.get("set-cookie").split(";")[0];
    guestDigests.push(createHash("sha256").update(cookie.slice("nrc_guest=".length)).digest("hex"));
    players.push({ nickname, headers: {
      cookie, "Content-Type": "application/json",
      ...(accounts[index] && { Authorization: "Bearer " + accounts[index].token }),
    } });
  }
  const [host, friend, guest] = players;
  /** 실제 API 응답을 반환하며 예외 상황도 HTTP 상태 코드로 확인한다. @example request(host, path, {}) */
  const request = async (player, path, body, status = 200) => {
    const response = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST", headers: player.headers, body: JSON.stringify(body),
    });
    assert.equal(response.status, status, path);
    return response.json();
  };
  /** 각 미니게임을 같은 두 계정·한 게스트로 시작한다. @example startMatch("oddbid", 1) */
  const startMatch = async (gameId, targetScore) => {
    const created = await request(host, "/rooms", { nickname: host.nickname }, 201);
    const id = created.roomId, path = "/rooms/" + id;
    testRoomIds.push(id);
    await request(friend, path + "/join", { nickname: friend.nickname });
    const joined = await request(guest, path + "/join", { nickname: guest.nickname });
    const goal = await request(host, path + "/target-score", { expectedRevision: 0, targetScore });
    const started = await request(host, path + "/start", { expectedRevision: goal.gameRevision });
    const startRound = expectedRevision => request(host, path + "/games", { gameId, expectedRevision });
    const room = await startRound(started.gameRevision);
    const act = (roundId, player, body, status) => request(player, path + "/games/" + roundId + "/actions", body, status);
    return { id, path, room, hostId: created.viewerId, guestId: joined.viewerId, startRound, act };
  };
  await t.test("OddBid 공동 우승 경기의 방 점수를 실제 계정별 승패로 저장한다", async auctionTest => {
    const { id, path, room: { game }, act } = await startMatch("oddbid", 1);
    // 해당 물건의 수집 임무가 없는 로그인 참가자가 100코인을 쓰면 다른 계정과 게스트가 공동 우승한다.
    const buyer = game.myMission.targetItem === game.item.id ? friend : host;
    const accepted = await act(game.roundId, buyer, { type: "bid", auctionId: game.auctionId, amount: 100 });
    const finishTime = accepted.game.endsAt + 120_000;
    auctionTest.mock.method(Date, "now", () => finishTime);
    const finished = await request(host, path);
    assert.equal(finished.finalWinnerIds.length, 2);
    for (const [index, player] of [host, friend].entries()) {
      const response = await fetch(endpoint, { headers: { Authorization: "Bearer " + accounts[index].token } });
      assert.equal(response.status, 200);
      const history = await response.json();
      const won = player !== buyer;
      assert.deepEqual(history.byGame.find(game => game.gameId === "oddbid"), {
        gameId: "oddbid", played: 1, wins: Number(won), losses: Number(!won),
      });
      const matches = history.recent.filter(match => match.roomId === id);
      assert.equal(matches.length, 1);
      assert.equal(matches[0].score, Number(won));
      assert.equal(matches[0].won, won);
    }
  });
  await t.test("눈치 넘버 세 라운드가 끝난 경기만 계정별로 기록하고 게스트는 제외한다", async numberTest => {
    const { id, path, room: { game }, act } = await startMatch("nunchi-number", 1);
    let now = game.serverNow;
    numberTest.mock.method(Date, "now", () => now);
    for (const [index, picks] of [[1, 2, 2], [2, 2, 1], [3, 3, 3]].entries()) {
      for (const [i, player] of players.entries()) {
        await request(player, path + "/presence", { connectionId: "f".repeat(32) });
        const room = await act(game.roundId, player, { type: "pick", turnNumber: index + 1, number: picks[i] });
        assert.equal(room.phase, "playing");
        if (i === 2) now = room.game.endsAt;
      }
    }
    const result = await request(host, path);
    assert.equal(result.phase, "finished");
    assert.equal(result.finalWinnerIds.length, 2);
    for (const [i, account] of accounts.entries()) {
      const response = await fetch(endpoint, { headers: { Authorization: "Bearer " + account.token } });
      assert.equal(response.status, 200);
      const history = await response.json();
      assert.deepEqual(history.byGame.find(type => type.gameId === "nunchi-number"), {
        gameId: "nunchi-number", played: 1, wins: Number(i === 0), losses: Number(i === 1),
      });
      const matches = history.recent.filter(row => row.roomId === id);
      assert.equal(matches.length, 1);
      assert.equal(matches[0].won, i === 0);
      assert.equal(matches[0].score, Number(i === 0));
    }
  });
  await t.test("베스킨라빈스31 두 판으로 목표에 도달하고 재전송해도 계정별 승패는 한 건이다", async gameTest => {
    const { id, hostId, guestId, room: firstRound, startRound, act } = await startMatch("baskin-31", 2);
    const enqueue = gameTest.mock.method(service, "enqueue");
    let room = firstRound;
    for (let round = 1; round <= 2; round++) {
      if (round === 2) room = await startRound(room.gameRevision);
      const { game } = room;
      // 세 명이 번갈아 세 개씩 말하면 A가 30에서 멈추고 B가 31을 말한다.
      for (let turn = 0; turn < 10; turn++) {
        await act(game.roundId, players[turn % 3], { type: "say", expectedLastNumber: turn * 3, count: 3 });
      }
      const last = { type: "say", expectedLastNumber: 30, count: 1 };
      room = await act(game.roundId, friend, last);
      await act(game.roundId, friend, last, 409);
      assert.equal(room.phase, round === 1 ? "playing" : "finished");
      assert.equal(enqueue.mock.callCount(), 0, "DB 방 정산은 같은 트랜잭션에서 즉시 기록한다.");
      assert.equal(await db.accountMatchResult.count({ where: { roomId: id } }), round === 1 ? 0 : 2);
    }
    assert.deepEqual(room.finalWinnerIds, [hostId, guestId]);
    const storedRoom = await db.storedRoom.findUniqueOrThrow({ where: { id } });
    const state = JSON.parse(storedRoom.state);
    assert.equal(state.phase, "finished");
    assert.deepEqual(state.finalWinnerIds, room.finalWinnerIds);
    const batch = (await db.accountMatchResult.findMany({ where: { roomId: id } })).map(row => ({
      ...row, finishedAt: row.finishedAt.toISOString(), score: Number(row.score),
    }));
    assert.deepEqual(batch.map(row => row.userId).sort(), accounts.map(account => account.id).sort());
    // DB 함수가 결과를 거절하면 같은 트랜잭션의 방 버전 변경도 롤백돼야 한다.
    const invalid = { ...batch[0], matchNumber: 2, score: -1 };
    await assert.rejects(app.get(RoomStorage).save(id, storedRoom.version, storedRoom.state, [invalid]),
      error => error.getStatus() === 503);
    assert.equal((await db.storedRoom.findUniqueOrThrow({ where: { id } })).version, storedRoom.version);
    service.enqueue(batch);
    await waitStored(1, id);

    for (const [index, account] of accounts.entries()) {
      const won = index === 0;
      const headers = { apikey: publicKey, Authorization: "Bearer " + account.token };
      const response = await fetch(endpoint, { headers });
      assert.equal(response.status, 200);
      const history = await response.json();
      assert.deepEqual(history.byGame.find(game => game.gameId === "baskin-31"), {
        gameId: "baskin-31", played: 1, wins: Number(won), losses: Number(!won),
      });
      const stored = await fetch(table + "?select=match_number,game_id,won,score&room_id=eq." + id, { headers });
      assert.equal(stored.status, 200);
      assert.deepEqual(await stored.json(), [{ match_number: 1, game_id: "baskin-31", won, score: won ? 2 : 0 }]);
    }
  });
  await t.test("한 장 더?는 보석을 확보한 공동 우승자와 빈손인 참가자의 경기 전적을 한 번만 저장한다", async () => {
    const { id, path, hostId, guestId, room, act } = await startMatch("one-more-card", 1);
    let { game } = room;
    // A와 게스트는 첫 카드에 귀환하고, B는 함정이 겹칠 때까지 남는다. 덱을 어떻게 섞어도 승패가 같다.
    for (let number = 1; number <= 3; number++) {
      const first = { type: "choose", expeditionNumber: number, cardNumber: 1, choice: "leave" };
      await act(game.roundId, host, first);
      await act(game.roundId, guest, first);
      for (let cardNumber = 1; game.stage === "choosing" && game.expeditionNumber === number; cardNumber++) {
        assert.equal(game.cards.length, cardNumber);
        assert.ok(cardNumber <= 13);
        game = (await act(game.roundId, friend, {
          ...first, cardNumber, choice: "continue",
        })).game;
      }
    }
    const finished = await request(host, path);
    assert.deepEqual(finished.finalWinnerIds, [hostId, guestId]);
    assert.ok(finished.previousResult.expeditions.every(expedition => expedition.endReason === "trap"));
    for (const [index, account] of accounts.entries()) {
      const won = index === 0;
      const response = await fetch(endpoint, { headers: { Authorization: "Bearer " + account.token } });
      assert.equal(response.status, 200);
      const history = await response.json();
      assert.deepEqual(history.byGame.find(row => row.gameId === "one-more-card"), {
        gameId: "one-more-card", played: 1, wins: Number(won), losses: Number(!won),
      });
      assert.deepEqual(history.recent.filter(row => row.roomId === id).map(({ won, score }) => [won, score]),
        [[won, Number(won)]]);
    }
  });
  await t.test("판 도중 API를 재시작하고 게스트 쿠키만으로 끝내도 판 시작 때의 두 계정에 한 번씩 정산한다", async () => {
    const { id, path, hostId, guestId, room, act } = await startMatch("baskin-31", 1);
    const { roundId } = room.game;
    await act(roundId, host, { type: "say", expectedLastNumber: 0, count: 3 });
    assert.equal(await db.accountMatchResult.count({ where: { roomId: id } }), 0);

    await app.close();
    app = await NestFactory.create(AppModule, { logger: false });
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();
    endpoint = origin + "/me/history";
    service = app.get(AccountHistoryService);
    const returning = players.map(({ headers }) => ({
      headers: { cookie: headers.cookie, "Content-Type": "application/json" },
    }));
    for (const player of returning) {
      const state = await request(player, path + "/presence", { connectionId: randomUUID().replaceAll("-", "") });
      assert.equal(state.game.roundId, roundId);
      assert.equal(state.game.lastNumber, 3);
      assert.equal(state.game.currentPlayerId, room.game.players[1].id);
    }
    for (let turn = 1; turn < 10; turn++) {
      await act(roundId, returning[turn % 3], { type: "say", expectedLastNumber: turn * 3, count: 3 });
    }
    const last = { type: "say", expectedLastNumber: 30, count: 1 };
    const finished = await act(roundId, returning[1], last);
    await act(roundId, returning[1], last, 409);
    assert.deepEqual(finished.finalWinnerIds, [hostId, guestId]);
    assert.equal(await db.accountMatchResult.count({ where: { roomId: id } }), 2);
    for (const [index, account] of accounts.entries()) {
      const won = index === 0;
      const headers = { apikey: publicKey, Authorization: "Bearer " + account.token };
      const stored = await fetch(table + "?select=match_number,game_id,won,score&room_id=eq." + id, { headers });
      assert.equal(stored.status, 200);
      assert.deepEqual(await stored.json(), [{ match_number: 1, game_id: "baskin-31", won, score: Number(won) }]);
      const history = await request({ headers }, "/me/history");
      assert.deepEqual(history.byGame.find(row => row.gameId === "baskin-31"),
        { gameId: "baskin-31", played: 2, wins: won ? 2 : 0, losses: won ? 0 : 2 });
    }
  });
  await t.test("최근 로그인한 회원이 본인만 탈퇴하고 기존 방에는 게스트로 복귀할 수 있다", async withdrawalTest => {
    const [other, former] = accounts;
    const membership = { headers: { cookie: friend.headers.cookie } };
    const roomPath = "/rooms/" + testRoomIds.at(-1);
    const before = await request(membership, roomPath);
    const withdraw = (token, accountId, confirmation = "탈퇴") => fetch(origin + "/me/account", {
      method: "DELETE",
      headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
      body: JSON.stringify({ accountId, confirmation }),
    });
    assert.equal((await withdraw(undefined, former.id)).status, 401);
    assert.equal((await withdraw(other.token, former.id)).status, 409);
    assert.equal((await withdraw(former.token, former.id, "")).status, 400);
    const roles = await db.$queryRaw`SELECT rolname FROM pg_roles
      WHERE rolname IN ('anon', 'authenticated', 'service_role')
        AND has_function_privilege(rolname, 'public.withdraw_account(uuid)', 'EXECUTE')`;
    assert.deepEqual(roles, []);
    for (const token of [null, other.token]) {
      const rpc = await fetch(url + "/rest/v1/rpc/withdraw_account", {
        method: "POST", body: JSON.stringify({ account_id: former.id }),
        headers: { apikey: publicKey, "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
      });
      assert.ok([401, 403, 404].includes(rpc.status), "브라우저에서 탈퇴 함수 직접 호출 거절");
    }
    const expiredLogin = Date.now() + 11 * 60_000;
    const clock = withdrawalTest.mock.method(Date, "now", () => expiredLogin);
    try {
      assert.equal((await withdraw(former.token, former.id)).status, 403);
    } finally {
      clock.mock.restore();
    }

    assert.ok(await db.accountMatchResult.count({ where: { userId: former.id } }) > 0);
    assert.equal((await withdraw(former.token, former.id)).status, 204);
    activeIds.delete(former.id);
    assert.equal(await db.accountMatchResult.count({ where: { userId: former.id } }), 0);
    const refresh = await fetch(url + "/auth/v1/token?grant_type=refresh_token", {
      method: "POST", headers: { apikey: publicKey, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: former.refreshToken }),
    });
    assert.ok([400, 401, 403].includes(refresh.status), "탈퇴한 계정의 로그인 갱신 거절");
    const after = await request(membership, roomPath);
    assert.ok(before.viewerId);
    assert.equal(after.viewerId, before.viewerId);
    assert.deepEqual(after.finalWinnerIds, before.finalWinnerIds);
  });
  const revoked = await fetch(endpoint, { headers: { Authorization: "Bearer " + accounts[1].token } });
  assert.equal(revoked.status, 401);
  service.enqueue(rows.map(row => ({ ...row, matchNumber: 3 })));
  await waitStored(3);
  const remaining = await fetch(endpoint, { headers: { Authorization: "Bearer " + accounts[0].token } });
  assert.equal(remaining.status, 200);
  assert.deepEqual((await remaining.json()).byGame.find(game => game.gameId === "liar"),
    { gameId: "liar", played: 2, wins: 2, losses: 0 });

  // 계정 탈퇴는 방의 좌석을 남기되 DB에 남은 두 종류의 계정 연결을 모두 끊는다.
  for (const saved of await db.storedRoom.findMany({ where: { id: { in: testRoomIds } } })) {
    const board = JSON.parse(saved.state);
    assert.ok([...board.completedSeats, ...board.roundAccounts].every(([, owner]) => owner !== accounts[1].id));
    const formerSeat = board.roundAccounts.find(([, account]) => account === null);
    if (formerSeat) {
      formerSeat[1] = accounts[1].id;
      const stale = await db.storedRoom.update({ where: { id: saved.id }, data: { state: JSON.stringify(board) } });
      assert.ok(JSON.parse(stale.state).roundAccounts.every(([, account]) => account !== accounts[1].id));
    }
  }
  // 운영자의 본인 확인을 거친 전적 삭제 후에는 늦게 재전송된 과거 경기만 걸러낸다.
  const owner = accounts[0].id;
  const forbiddenErase = await fetch(url + "/rest/v1/rpc/erase_account_history", {
    method: "POST", headers: { apikey: publicKey, Authorization: "Bearer " + accounts[0].token, "Content-Type": "application/json" },
    body: JSON.stringify({ account_id: owner }),
  });
  assert.ok([403, 404].includes(forbiddenErase.status));
  const latest = await db.accountMatchResult.findFirstOrThrow({ where: { userId: owner }, orderBy: { finishedAt: "desc" } });
  await db.$executeRaw`SELECT public.erase_account_history(${owner}::uuid)`;
  service.enqueue(rows);
  await waitStored(1);
  assert.equal(await db.accountMatchResult.count({ where: { userId: owner } }), 0);
  // 앞선 테스트가 가상 시계로 끝낸 5회 경매보다 뒤에 새 경기가 끝난다.
  const nextFinish = Math.max(Date.now(), latest.finishedAt.getTime()) + 1000;
  service.enqueue([{ ...rows[0], matchNumber: 101, finishedAt: new Date(nextFinish).toISOString() }]);
  await waitStored(101);
  assert.equal(await db.accountMatchResult.count({ where: { userId: owner } }), 1);
});
