import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoom, request, startGuest } from "./room-client.mjs";

/** 성공한 방 스냅샷만 읽는다. @example const room = await readRoom(path, host); */
const readRoom = async (path, session, input) => {
  const response = await request(path, session, input);
  assert.equal(response.status, 200);
  return response.json();
};

// 같은 세션의 두 탭과 늦게 도착한 이전 차례가 숫자를 두 번 진행시키지 않는지 확인한다.
test("베스킨라빈스31은 두 명부터 시작하고 재접속·동시 제출에도 같은 차례와 기록을 유지한다", async () => {
  const [host, friend, watcher] = await Promise.all(Array.from({ length: 3 }, startGuest));
  const { roomId, viewerId: hostId } = await createRoom(host);
  const path = "/rooms/" + roomId;
  const initial = await readRoom(path + "/start", host, {});
  const selection = { gameId: "baskin-31", expectedRevision: initial.gameRevision };
  assert.equal((await request(path + "/games", host, selection)).status, 409);
  const { viewerId: friendId } = await readRoom(path + "/join", friend, { nickname: "방장" });
  assert.equal((await request(path + "/games", friend, selection)).status, 403);
  const start = await readRoom(path + "/games", host, selection);
  const actions = path + "/games/" + start.game.roundId + "/actions";
  const say = (session, expectedLastNumber, count) => request(actions, session, { type: "say", expectedLastNumber, count });
  assert.deepEqual(start.game.players.map(player => player.id), [hostId, friendId]);
  assert.equal(start.game.currentPlayerId, hostId);
  assert.equal((await request(path, watcher)).status, 403);
  assert.equal((await say(watcher, 0, 1)).status, 403);
  await readRoom(path + "/join", watcher, { nickname: "관전" });
  assert.equal((await say(watcher, 0, 1)).status, 403);
  assert.equal((await say(friend, 0, 1)).status, 409);
  assert.equal((await request(actions, friend, { type: "cancel" })).status, 403);
  for (const count of [0, 4, 1.5, "3", null]) assert.equal((await say(host, 0, count)).status, 400);
  for (const last of [undefined, -1, 31, "0", 0.5]) assert.equal((await say(host, last, 1)).status, 400);
  assert.equal((await request(actions, host, { type: "skip" })).status, 400);
  assert.deepEqual((await readRoom(path, watcher)).game, start.game);

  const simultaneous = await Promise.all([say(host, 0, 2), say(host, 0, 2)]);
  assert.deepEqual(simultaneous.map(result => result.status).sort(), [200, 409]);
  const conn = { connectionId: "a".repeat(32) };
  await readRoom(path + "/presence", friend, conn);
  assert.equal((await request(path + "/leave", friend, conn)).status, 204);
  const paused = await readRoom(path, watcher);
  assert.deepEqual(paused.game.moves, [{ playerId: hostId, from: 1, to: 2 }]);
  assert.equal(paused.game.currentPlayerId, friendId);
  assert.equal((await say(friend, 2, 1)).status, 403);
  const back = await readRoom(path + "/presence", friend, { connectionId: "b".repeat(32) });
  assert.equal(back.viewerId, friendId);
  assert.deepEqual(back.game, paused.game);
  assert.equal((await say(friend, 2, 1)).status, 200);
  assert.equal((await say(host, 0, 2)).status, 409);
  assert.equal((await readRoom(path, host)).game.lastNumber, 3);
  const canceled = await readRoom(actions, host, { type: "cancel" });
  assert.equal(canceled.game, null);
  assert.equal(canceled.previousResult, null);
  assert.ok(canceled.leaderboard.every(row => row.score === 0));
  const next = await readRoom(path + "/games", host, { ...selection, expectedRevision: canceled.gameRevision });
  assert.notEqual(next.game.roundId, start.game.roundId);
  assert.equal((await say(host, 3, 1)).status, 409);
  assert.equal(next.game.lastNumber, 0);
});

test("31을 말한 사람만 패배하고 승자들은 한 번씩 득점하며 새 게임에서도 방 점수를 유지한다", async () => {
  const [a, b, c, watcher] = await Promise.all(Array.from({ length: 4 }, startGuest));
  const { roomId, viewerId: aId } = await createRoom(a);
  const path = "/rooms/" + roomId;
  const { viewerId: bId } = await readRoom(path + "/join", b, { nickname: "둘" });
  const { viewerId: cId } = await readRoom(path + "/join", c, { nickname: "셋" });
  const goal = await readRoom(path + "/target-score", a, { targetScore: 1, expectedRevision: 0 });
  await readRoom(path + "/start", a, { expectedRevision: goal.gameRevision });
  const start = await readRoom(path + "/games", a, { gameId: "baskin-31", expectedRevision: goal.gameRevision });
  const actions = path + "/games/" + start.game.roundId + "/actions";
  const { viewerId: watcherId } = await readRoom(path + "/join", watcher, { nickname: "관전자" });

  for (let turn = 0; turn < 10; turn++) {
    const count = turn === 9 ? 2 : 3;
    const response = await readRoom(actions, [a, b, c][turn % 3], { type: "say", expectedLastNumber: turn * 3, count });
    assert.equal(response.phase, "playing");
    assert.equal(response.game.lastNumber, turn * 3 + count);
    assert.equal(response.game.moves.length, turn + 1);
    assert.ok(response.leaderboard.every(row => row.score === 0));
  }
  assert.equal((await request(actions, b, { type: "say", expectedLastNumber: 29, count: 3 })).status, 400);
  const lastMove = { type: "say", expectedLastNumber: 29, count: 2 };
  const results = await Promise.all([request(actions, b, lastMove), request(actions, b, lastMove)]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const finished = await readRoom(path, watcher);
  assert.equal(finished.phase, "finished");
  assert.equal(finished.game.currentPlayerId, null);
  assert.equal(finished.game.stage, "result");
  assert.equal(finished.previousResult.loserId, bId);
  assert.deepEqual(finished.previousResult.moves.at(-1), { playerId: bId, from: 30, to: 31 });
  assert.deepEqual(new Set(finished.finalWinnerIds), new Set([aId, cId]));
  assert.deepEqual(Object.fromEntries(finished.leaderboard.map(row => [row.id, row.score])),
    { [aId]: 1, [bId]: 0, [cId]: 1, [watcherId]: 0 });
  assert.equal(finished.matchHistory.length, 1);
  const selection = { gameId: "liar", targetScore: 2, expectedRevision: finished.gameRevision };
  const preview = await readRoom(path + "/game-selection", a, selection);
  assert.equal(preview.phase, "finished");
  assert.equal(preview.matchGameId, "baskin-31");
  assert.equal(preview.targetScore, 1);
  assert.deepEqual(preview.matchHistory, finished.matchHistory);
  assert.deepEqual(preview.pendingGame, { gameId: "liar", targetScore: 2 });
  assert.deepEqual((await readRoom(path, watcher)).pendingGame, preview.pendingGame);
  assert.equal((await request(path + "/matches", a, selection)).status, 409);
  const confirm = { ...selection, expectedRevision: preview.gameRevision };
  assert.equal((await request(path + "/matches", a, { ...confirm, targetScore: 1 })).status, 409);
  const next = await readRoom(path + "/matches", a, confirm);
  assert.equal(next.pendingGame, null);
  assert.equal(next.game.kind, "liar");
  assert.deepEqual(next.previousResult, finished.previousResult);
  assert.deepEqual(next.leaderboard, finished.leaderboard);
  assert.ok(next.matchLeaderboard.every(row => row.score === 0));
});
