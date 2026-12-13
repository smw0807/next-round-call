import assert from "node:assert/strict";
import { test } from "node:test";
import { RoomsService } from "../dist/rooms/rooms.service.js";
import { createRoom, request, startGuest } from "./room-client.mjs";

// 정원을 초과한 방은 게임을 선택할 수 없고, 접속자가 줄면 같은 상태에서 시작할 수 있다.
test("OddBid는 3~10명이 접속해야 시작하고 중단된 판에는 방 점수를 지급하지 않는다", async () => {
  const host = await startGuest();
  const room = await createRoom(host);
  const path = "/rooms/" + room.roomId;
  await request(path + "/start", host, {});
  const select = revision => request(path + "/games", host, { gameId: "oddbid", expectedRevision: revision });
  const guests = [];
  for (let i = 0; i < 10; i++) {
    guests.push(await startGuest());
    assert.equal((await request(path + "/join", guests[i], { nickname: "손님" + i })).status, 200);
    if (i === 0) assert.equal((await select(0)).status, 409);
  }
  for (const gameId of ["liar", "oddbid", "nunchi-number", "baskin-31", "one-more-card"]) {
    const response = await request(path + "/games", host, { gameId, expectedRevision: 0 });
    assert.equal(response.status, 409, gameId);
    assert.match((await response.json()).message, /10명/);
  }
  const tab = { connectionId: "f".repeat(32) };
  await request(path + "/presence", guests.at(-1), tab);
  await request(path + "/leave", guests.at(-1), tab);
  const started = await select(0);
  assert.equal(started.status, 200);
  const { game } = await started.json();
  assert.equal(game.players.length, 10);
  const cancel = await request(path + "/games/" + game.roundId + "/actions", host, { type: "cancel" });
  const canceled = await cancel.json();
  assert.equal(canceled.game, null);
  assert.equal(canceled.previousResult, null);
  assert.ok(canceled.leaderboard.every(row => row.score === 0));
  const next = await (await select(canceled.gameRevision)).json();
  assert.notEqual(next.game.roundId, game.roundId);
  assert.equal((await request(path + "/games/" + game.roundId + "/actions", host, {
    type: "bid", auctionId: game.auctionId, amount: 5,
  })).status, 409);
  assert.equal(next.game.lotNumber, 1);
  assert.equal(next.game.highestBid, 0);
});

test("아무도 폴링하지 않아도 서버 마감 타이머가 경매 5회와 전적 정산을 완료한다", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const batches = [];
  const rooms = new RoomsService({
    identify: async () => ({ userId: "test-host", expiresAt: Date.now() + 300_000 }),
    enqueue: rows => batches.push(rows),
    pending: () => false,
  });
  t.after(() => rooms.onModuleDestroy());
  const { roomId } = await rooms.create("host", "방장", "test-host");
  await rooms.join(roomId, "second", "친구");
  await rooms.join(roomId, "third", "손님");
  const goal = rooms.setTargetScore(roomId, "host", { targetScore: 1, expectedRevision: 0 });
  await rooms.start(roomId, "host", goal.gameRevision, "test-host");
  await rooms.selectGame(roomId, "host", { gameId: "oddbid", expectedRevision: goal.gameRevision }, "test-host");
  t.mock.timers.tick(145_000);
  assert.equal(batches.length, 1);
  assert.equal(batches[0][0].gameId, "oddbid");
  assert.equal(batches[0][0].score, 1);
  const finished = await rooms.read(roomId, "host");
  assert.equal(finished.finalWinnerIds.length, 3);
  assert.equal(finished.game.lotResults.length, 5);
  assert.equal(batches.length, 1);
});

test("목표 2점인 OddBid 경기에서 두 번의 5회 경매를 마치면 공동 우승이 확정된다", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const host = await startGuest();
  const cookies = [host, await startGuest(), await startGuest()];
  const room = await createRoom(host);
  const path = "/rooms/" + room.roomId;
  for (const guest of cookies.slice(1)) await request(path + "/join", guest, { nickname: "손님" });
  const goal = await (await request(path + "/target-score", host, { targetScore: 2, expectedRevision: 0 })).json();
  await request(path + "/start", host, { expectedRevision: goal.gameRevision });
  const startSet = revision => request(path + "/games", host, { gameId: "oddbid", expectedRevision: revision });
  const first = await (await startSet(goal.gameRevision)).json();
  now += 145_000;
  const reconnect = cookie => request(path + "/presence", cookie, { connectionId: "f".repeat(32) });
  await reconnect(host);
  await Promise.all(cookies.slice(1).map(reconnect));
  const afterOne = await (await request(path, host)).json();
  assert.equal(afterOne.phase, "playing");
  assert.equal(afterOne.game.stage, "result");
  assert.ok(afterOne.leaderboard.every(row => row.score === 1));
  const attempts = await Promise.all([startSet(afterOne.gameRevision), startSet(afterOne.gameRevision)]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409]);
  const second = await attempts.find(response => response.ok).json();
  assert.equal(second.previousResult.roundId, first.game.roundId);
  assert.notEqual(second.game.roundId, first.game.roundId);
  assert.ok(second.game.players.every(player => player.coins === 100));
  assert.equal(second.game.lotNumber, 1);
  now += 145_000;
  const final = await (await request(path, host)).json();
  assert.equal(final.phase, "finished");
  assert.equal(final.matchHistory.length, 1);
  assert.equal(final.finalWinnerIds.length, 3);
  assert.ok(final.matchLeaderboard.every(row => row.score === 2));
  assert.deepEqual(final.matchLeaderboard, final.leaderboard);
});
