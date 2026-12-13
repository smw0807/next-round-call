import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoom, request, startGuest } from "./room-client.mjs";

/** 성공한 방 응답의 상태를 읽는다. @example const room = await readRoom(path, host); */
const readRoom = async (path, session, input) => {
  const response = await request(path, session, input);
  assert.equal(response.status, 200);
  return response.json();
};

test("한 장 더?는 선택을 숨기고 재접속·중복 요청 이후에도 세 탐험의 방 점수를 한 번만 정산한다", async () => {
  const [host, friend, observer] = await Promise.all(Array.from({ length: 3 }, startGuest));
  const { roomId, viewerId: hostId } = await createRoom(host);
  const path = "/rooms/" + roomId;
  const goal = await readRoom(path + "/target-score", host, { expectedRevision: 0, targetScore: 1 });
  await readRoom(path + "/start", host, { expectedRevision: goal.gameRevision });
  const selection = { gameId: "one-more-card", expectedRevision: goal.gameRevision };
  assert.equal((await request(path + "/games", host, selection)).status, 409);
  const { viewerId: friendId } = await readRoom(path + "/join", friend, { nickname: "친구" });
  assert.equal((await request(path + "/games", friend, selection)).status, 403);
  const { game } = await readRoom(path + "/games", host, selection);
  const actions = path + "/games/" + game.roundId + "/actions";
  const leave = { type: "choose", expeditionNumber: 1, cardNumber: 1, choice: "leave" };
  assert.equal((await request(path, observer)).status, 403);
  const { viewerId: observerId } = await readRoom(path + "/join", observer, { nickname: "관전자" });
  assert.equal((await request(actions, observer, leave)).status, 403);
  assert.equal((await request(actions, friend, { type: "cancel" })).status, 403);
  assert.equal((await request(actions, host, { ...leave, choice: "unknown" })).status, 400);

  const before = await readRoom(path, observer);
  const submitted = await Promise.all([readRoom(actions, host, leave), readRoom(actions, host, leave)]);
  assert.equal(submitted[0].gameRevision, submitted[1].gameRevision);
  assert.equal(submitted[0].game.myChoice, "leave");
  // 제출 수 이외의 공개 상태가 바뀌면 잔액이나 명단으로 상대의 비밀 선택을 알 수 있다.
  const after = await readRoom(path, observer);
  assert.deepEqual(after.game, { ...before.game, submittedCount: 1 });
  assert.deepEqual((await readRoom(path, friend)).game, after.game);
  const restored = await readRoom(path + "/presence", host, { connectionId: "a".repeat(32) });
  assert.equal(restored.viewerId, hostId);
  assert.equal(restored.game.myChoice, "leave");
  assert.equal((await request(actions, host, { ...leave, choice: "continue" })).status, 409);
  let room = await readRoom(actions, friend, leave);
  assert.equal(room.game.expeditionNumber, 2);
  assert.equal(room.game.expeditions[0].endReason, "returned");
  assert.equal((await request(actions, friend, leave)).status, 409);
  for (const expeditionNumber of [2, 3]) {
    const nextChoice = { ...leave, expeditionNumber };
    await readRoom(actions, friend, nextChoice);
    room = await readRoom(actions, host, nextChoice);
  }
  assert.equal(room.phase, "finished");
  assert.deepEqual(room.finalWinnerIds, [hostId, friendId]);
  assert.equal(room.previousResult.expeditions.length, 3);
  assert.equal(room.previousResult.standings.length, 2);
  assert.deepEqual(Object.fromEntries(room.leaderboard.map(row => [row.id, row.score])),
    { [hostId]: 1, [friendId]: 1, [observerId]: 0 });
  assert.equal((await request(actions, host, { ...leave, expeditionNumber: 3 })).status, 409);
  assert.deepEqual((await readRoom(path, observer)).matchHistory, room.matchHistory);
  const rematch = await readRoom(path + "/matches", host, {
    gameId: "baskin-31", targetScore: 2, expectedRevision: room.gameRevision,
  });
  assert.equal(rematch.game.kind, "baskin-31");
  assert.deepEqual(rematch.previousResult, room.previousResult);
  assert.deepEqual(rematch.leaderboard, room.leaderboard);
  assert.ok(rematch.matchLeaderboard.every(row => row.score === 0));
});

test("한 장 더?는 10명까지 시작하고, 중단된 판의 선택을 다음 판에 반영하지 않는다", async () => {
  const [host, ...guests] = await Promise.all(Array.from({ length: 11 }, startGuest));
  const { roomId } = await createRoom(host);
  const path = "/rooms/" + roomId;
  for (const [i, guest] of guests.entries()) await readRoom(path + "/join", guest, { nickname: "손님" + i });
  const started = await readRoom(path + "/start", host, {});
  const selection = { gameId: "one-more-card", expectedRevision: started.gameRevision };
  assert.equal((await request(path + "/games", host, selection)).status, 409);
  const connection = { connectionId: "b".repeat(32) };
  await readRoom(path + "/presence", guests.at(-1), connection);
  assert.equal((await request(path + "/leave", guests.at(-1), connection)).status, 204);
  const { game } = await readRoom(path + "/games", host, selection);
  assert.equal(game.players.length, 10);
  const actions = path + "/games/" + game.roundId + "/actions";
  const choice = { type: "choose", expeditionNumber: 1, cardNumber: 1, choice: "leave" };
  await readRoom(actions, guests[0], choice);
  const canceled = await readRoom(actions, host, { type: "cancel" });
  assert.equal(canceled.game, null);
  assert.equal(canceled.previousResult, null);
  assert.ok(canceled.leaderboard.every(row => row.score === 0));
  const next = await readRoom(path + "/games", host, { ...selection, expectedRevision: canceled.gameRevision });
  assert.notEqual(next.game.roundId, game.roundId);
  assert.equal((await request(actions, guests[0], choice)).status, 409);
  assert.equal((await readRoom(path, guests[0])).game.submittedCount, 0);
});
