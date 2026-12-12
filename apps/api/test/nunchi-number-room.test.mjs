import assert from "node:assert/strict";
import { test } from "node:test";
import { RoomsService } from "../dist/rooms/rooms.service.js";
import { createRoom, request, startGuest } from "./room-client.mjs";

test("눈치 넘버는 참가자 선택을 숨기고 세 라운드 공동 우승을 한 번만 정산한다", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const [host, second, third, spectator] = await Promise.all(Array.from({ length: 4 }, startGuest));
  const { roomId } = await createRoom(host);
  const path = "/rooms/" + roomId;
  await request(path + "/join", second, { nickname: "친구" });
  const goal = await (await request(path + "/target-score", host, { expectedRevision: 0, targetScore: 1 })).json();
  await request(path + "/start", host, { expectedRevision: goal.gameRevision });
  const select = { gameId: "nunchi-number", expectedRevision: goal.gameRevision };
  assert.equal((await request(path + "/games", host, select)).status, 409);
  await request(path + "/join", third, { nickname: "친구" });
  assert.equal((await request(path + "/games", second, select)).status, 403);
  const started = await (await request(path + "/games", host, select)).json();
  const actions = path + "/games/" + started.game.roundId + "/actions";
  const pick = (cookie, turnNumber, number) => request(actions, cookie, { type: "pick", turnNumber, number });
  const read = async cookie => (await request(path, cookie)).json();
  const keepOnline = cookie => request(path + "/presence", cookie, { connectionId: "e".repeat(32) });
  assert.equal((await request(path, spectator)).status, 403);
  await request(path + "/join", spectator, { nickname: "관전자" });
  assert.equal((await pick(spectator, 1, 6)).status, 403);
  assert.equal((await request(actions, second, { type: "cancel" })).status, 403);

  for (const [index, choices] of [[1, 1, 2], [3, 1, 3], [4, 4, 4]].entries()) {
    const turn = index + 1;
    await Promise.all([host, second, third, spectator].map(keepOnline));
    if (turn > 1) assert.equal((await pick(host, turn - 1, 5)).status, 409);
    assert.equal((await pick(host, turn, choices[0])).status, 200);
    const reconnect = await (await keepOnline(host)).json();
    assert.equal(reconnect.game.myPick, choices[0]);
    const retry = await (await pick(host, turn, choices[0])).json();
    assert.equal(retry.gameRevision, reconnect.gameRevision);
    const waiting = (await read(second)).game;
    assert.equal(waiting.submittedCount, 1);
    assert.equal(waiting.myPick, null);
    assert.deepEqual(waiting.groups, []);
    assert.equal((await pick(second, turn, choices[1])).status, 200);
    const revealing = await (await pick(third, turn, choices[2])).json();
    assert.equal(revealing.game.stage, "revealing");
    assert.deepEqual(revealing.game.groups.map(group => group.number), [1]);
    if (turn === 3) assert.equal((await request(actions, host, { type: "cancel" })).status, 409);
    now = revealing.game.endsAt;
  }
  const result = await read(host);
  assert.equal(result.phase, "finished");
  const playerIds = started.game.players.map(p => p.id);
  assert.deepEqual(result.previousResult.rounds.map(turn => turn.winnerId), [playerIds[2], playerIds[1], null]);
  assert.deepEqual(new Set(result.finalWinnerIds), new Set(playerIds.slice(1)));
  for (const entry of result.leaderboard) assert.equal(entry.score, Number(result.finalWinnerIds.includes(entry.id)));
  assert.equal((await pick(third, 3, 4)).status, 409);
  assert.deepEqual((await read(spectator)).matchHistory, result.matchHistory);
  const rematch = await (await request(path + "/matches", host, {
    gameId: "liar", targetScore: 2, expectedRevision: result.gameRevision,
  })).json();
  assert.equal(rematch.game.kind, "liar");
  assert.deepEqual(rematch.previousResult, result.previousResult);
  assert.deepEqual(rematch.leaderboard, result.leaderboard);
  assert.ok(rematch.matchLeaderboard.every(player => player.score === 0));
});

test("폴링이나 제출이 없는 판도 타이머로 끝나며 전원 0점으로 다음 판을 연다", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const rooms = new RoomsService({
    identify: async () => null, pending: () => false, enqueue: () => assert.fail("무승 판은 전적을 저장할 수 없다"),
  });
  t.after(() => rooms.onModuleDestroy());
  const { roomId } = await rooms.create("host", "방장");
  await rooms.join(roomId, "b", "둘");
  await rooms.join(roomId, "c", "셋");
  const started = await rooms.start(roomId, "host");
  const select = revision => rooms.selectGame(roomId, "host", { gameId: "nunchi-number", expectedRevision: revision });
  const first = await select(started.gameRevision);
  t.mock.timers.tick(51_000);
  for (const session of ["host", "b", "c"]) await rooms.heartbeat(roomId, session, "f".repeat(32));
  const result = await rooms.read(roomId, "host");
  assert.equal(result.game.stage, "result");
  assert.equal(result.phase, "playing");
  assert.deepEqual(result.finalWinnerIds, []);
  assert.equal(result.previousResult.rounds.length, 3);
  assert.ok(result.game.standings.every(entry => entry.wins === 0 && !entry.awarded));
  assert.ok(result.leaderboard.every(entry => entry.score === 0));
  const next = await select(result.gameRevision);
  assert.notEqual(next.game.roundId, first.game.roundId);
  assert.equal(next.game.turnNumber, 1);
  assert.deepEqual(next.game.rounds, []);
  assert.deepEqual(next.previousResult, result.previousResult);
  const canceled = rooms.actInGame(roomId, next.game.roundId, "host", { type: "cancel" });
  assert.equal(canceled.game, null);
  assert.deepEqual(canceled.leaderboard, result.leaderboard);
  assert.throws(() => rooms.actInGame(roomId, next.game.roundId, "host", {
    type: "pick", turnNumber: 1, number: 1,
  }), /현재 진행 중인 판/);
});

test("전원 제출 후 아무도 조회하지 않아도 서버가 조기 공개와 최종 승점을 정산한다", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const batches = [];
  const rooms = new RoomsService({
    identify: async authorization => authorization ? { userId: "test-host", expiresAt: Date.now() + 120_000 } : null,
    pending: () => false,
    enqueue: rows => batches.push(rows),
  });
  t.after(() => rooms.onModuleDestroy());
  const { roomId } = await rooms.create("host", "방장", "host-account");
  await rooms.join(roomId, "b", "둘");
  await rooms.join(roomId, "c", "셋");
  const goal = rooms.setTargetScore(roomId, "host", { expectedRevision: 0, targetScore: 1 });
  await rooms.start(roomId, "host", goal.gameRevision, "host-account");
  const { game } = await rooms.selectGame(roomId, "host", { gameId: "nunchi-number", expectedRevision: goal.gameRevision }, "host-account");
  for (const [session, number] of [["host", 1], ["b", 2], ["c", 2]]) {
    rooms.actInGame(roomId, game.roundId, session, { type: "pick", turnNumber: 1, number });
  }
  // 첫 공개 7초와 나머지 두 라운드 17초씩이 끝나는 순간에 기록한다.
  t.mock.timers.tick(40_999);
  assert.equal(batches.length, 0);
  t.mock.timers.tick(1);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].map(row => [row.gameId, row.won, row.score]), [["nunchi-number", true, 1]]);
  await rooms.read(roomId, "host");
  assert.equal(batches.length, 1);
});
