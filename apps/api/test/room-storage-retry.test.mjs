import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { roomRetentionMs } from "../dist/rooms/room-retention.js";
import { restoreRoom } from "../dist/rooms/room-state.js";
import { RoomsService } from "../dist/rooms/rooms.service.js";
import { RoomStorageConflict } from "../dist/room-storage/room-storage.js";

// DB 트랜잭션이 성공한 직후 응답만 끊길 때와 커밋 전에 실패할 때를 따로 검증한다.
for (const lostResponse of [false, true]) {
  test(`방 점수 정산 중 ${lostResponse ? "커밋 응답 유실" : "저장 실패"} 후 재시도해도 한 번만 반영한다`, async t => {
    let stored;
    let failNextWrite = false;
    let settlements = 0;
    const storage = {
      enabled: true,
      load: async () => stored,
      save: async (id, version, state, rows = []) => {
        if ((stored?.version ?? null) !== version) throw new RoomStorageConflict();
        const failing = failNextWrite;
        failNextWrite = false;
        if (failing && !lostResponse) throw new Error("저장 실패");
        stored = { version: (version ?? 0) + 1, state };
        if (rows.length) settlements++;
        if (failing) throw new Error("응답 유실");
        return stored.version;
      },
    };
    const rooms = new RoomsService({
      identify: async () => ({ userId: "a", expiresAt: Date.now() + 60_000 }), pending: () => false,
    }, storage);
    t.after(() => rooms.onModuleDestroy());
    const { roomId } = await rooms.create("host", "방장", "로그인");
    const run = action => rooms.withRoom(roomId, action);
    const guest = await rooms.join(roomId, "guest", "친구");
    const goal = await run(() => rooms.setTargetScore(roomId, "host", { targetScore: 1, expectedRevision: 0 }));
    const selected = await run(() => rooms.setGameSelection(roomId, "host", {
      gameId: "baskin-31", expectedRevision: goal.gameRevision,
    }));
    const restored = restoreRoom(roomId, stored);
    assert.equal(restored.phase, "waiting");
    assert.equal(restored.game, null);
    assert.deepEqual(restored.pendingGame, { gameId: "baskin-31", targetScore: 1 });
    const { game } = await rooms.selectGame(roomId, "host", {
      gameId: "baskin-31", expectedRevision: selected.gameRevision,
    }, "로그인");
    const say = (session, last, count) => run(() => rooms.actInGame(roomId, game.roundId, session, {
      type: "say", expectedLastNumber: last, count,
    }));
    for (let turn = 0; turn < 10; turn++) await say(turn % 2 === 0 ? "host" : "guest", turn * 3, 3);
    failNextWrite = true;
    await assert.rejects(say("host", 30, 1), lostResponse ? /응답 유실/ : /저장 실패/);
    const room = await rooms.read(roomId, "guest");
    assert.equal(room.phase, "finished");
    assert.deepEqual(room.finalWinnerIds, [guest.viewerId]);
    assert.equal(room.leaderboard[0].score, 1);
    await assert.rejects(say("host", 30, 1), error => error.getStatus() === 409);
    assert.equal(settlements, 1);
    assert.equal(JSON.parse(stored.state).matchHistory.length, 1);
  });
}

test("구버전 DB 방의 미완료 판만 한 번 중단하고 확정 점수로 다음 판을 연다", async t => {
  const legacy = {
    format: 1, phase: "playing", matchNumber: 2, matchGameId: "baskin-31",
    matchHistory: [], targetScore: 4, finalWinnerIds: [],
    hostId: "A", hostReconnectUntil: 0, gameRevision: 8, interruptedRound: true,
    previousResult: null, drawnWords: [], completedSeats: [["A", null], ["B", null]],
    members: [
      { session: "host", participant: { id: "A", nickname: "방장" }, totalScore: 3, matchScore: 1 },
      { session: "guest", participant: { id: "B", nickname: "손님" }, totalScore: 1, matchScore: 0 },
    ],
  };
  let record = { version: 10, state: JSON.stringify(legacy) };
  const storage = {
    enabled: true, load: async () => record,
    save: async (_id, version, state) => {
      assert.equal(version, record.version);
      record = { version: version + 1, state };
      return record.version;
    },
  };
  const rooms = new RoomsService({}, storage);
  t.after(() => rooms.onModuleDestroy());
  const lobby = await rooms.heartbeat("room", "host", "a".repeat(32));
  assert.equal(lobby.gameRevision, 9);
  assert.equal(lobby.pendingGame, null);
  assert.equal(lobby.game, null);
  assert.equal(lobby.leaderboard[0].score, 3);
  assert.equal(lobby.matchLeaderboard[0].score, 1);
  await rooms.heartbeat("room", "guest", "b".repeat(32));
  const opened = await rooms.selectGame("room", "host", { gameId: "baskin-31", expectedRevision: 9 });
  assert.equal(opened.matchNumber, 2);
  assert.equal(opened.game.lastNumber, 0);
  assert.equal(JSON.parse(record.state).format, 2);
});

for (const downtime of [90_000, roomRetentionMs + 90_000]) {
  test(`API가 ${downtime}ms 중단되고 DB 조회를 재시도해도 원래 마감 시각에 개인 전적을 정산한다`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    let stored;
    let lookups = 0;
    const rows = [];
    const storage = {
      enabled: true,
      load: async () => stored,
      save: async (_id, version, state, results = []) => {
        assert.equal(version, stored?.version ?? null);
        stored = { version: (version ?? 0) + 1, state };
        rows.push(...results);
        return stored.version;
      },
      cleanupExpired: async () => {},
      pendingTimedRooms: async () => {
        if (++lookups === 1) throw new Error("DB 연결 대기");
        return [roomId];
      },
    };
    const history = {
      identify: async () => ({ userId: "계정", expiresAt: Date.now() + 60_000 }), pending: () => false,
    };
    const first = new RoomsService(history, storage);
    t.after(() => first.onModuleDestroy());
    const { roomId, viewerId } = await first.create("host", "방장");
    await first.join(roomId, "friend", "친구");
    await first.join(roomId, "third", "셋째");
    const goal = await first.withRoom(roomId, () => first.setTargetScore(roomId, "host", { targetScore: 1, expectedRevision: 0 }));
    await first.start(roomId, "host", goal.gameRevision);
    const { game } = await first.selectGame(roomId, "host", { gameId: "nunchi-number", expectedRevision: goal.gameRevision }, "로그인");
    await first.withRoom(roomId, () => first.actInGame(roomId, game.roundId, "host", { type: "pick", turnNumber: 1, number: 1 }));
    await first.onModuleDestroy();
    t.mock.timers.tick(downtime);
    const resumed = new RoomsService(history, storage);
    t.after(() => resumed.onModuleDestroy());
    resumed.onApplicationBootstrap();
    await setImmediate();
    assert.equal(JSON.parse(stored.state).phase, "playing");
    t.mock.timers.tick(5_000);
    await setImmediate();
    assert.equal(lookups, 2);
    assert.deepEqual(JSON.parse(stored.state).finalWinnerIds, [viewerId]);
    t.mock.timers.tick(10_000);
    await setImmediate();
    assert.deepEqual(rows.map(({ userId, score, won }) => ({ userId, score, won })), [{ userId: "계정", score: 1, won: true }]);
    assert.equal(JSON.parse(stored.state).lastActivityAt, Date.parse(rows[0].finishedAt));
    if (downtime > roomRetentionMs) {
      await assert.rejects(resumed.read(roomId, "host"), error => error.getStatus() === 404);
    }
  });
}

for (const reloadFails of [false, true]) {
  test(`탈퇴로 타이머 정산의 저장 버전이 충돌하면 조회 없이 다시 정산한다 (복구 조회 실패: ${reloadFails})`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    let stored;
    let failReload = reloadFails;
    const writtenRows = [];
    const storage = {
      enabled: true,
      save: async (_id, version, state, rows = []) => {
        if (version !== (stored?.version ?? null)) throw new RoomStorageConflict();
        stored = { version: (version ?? 0) + 1, state };
        writtenRows.push(...rows);
        return stored.version;
      },
      load: async (_id, includeExpired) => {
        assert.ok(includeExpired);
        if (failReload) {
          failReload = false;
          throw new Error("복구 조회 실패");
        }
        return stored;
      },
      pendingTimedRooms: async () => [roomId],
    };
    const history = { identify: async id => ({ userId: id, expiresAt: Date.now() + 60_000 }), pending: () => false };
    const rooms = new RoomsService(history, storage);
    t.after(() => rooms.onModuleDestroy());
    const { roomId } = await rooms.create("host", "방장", "탈퇴계정");
    await rooms.join(roomId, "friend", "친구", "남은계정");
    await rooms.join(roomId, "guest", "게스트");
    const goal = await rooms.withRoom(roomId, () => rooms.setTargetScore(roomId, "host", { targetScore: 1, expectedRevision: 0 }));
    await rooms.start(roomId, "host", goal.gameRevision, "탈퇴계정");
    await rooms.selectGame(roomId, "host", { gameId: "oddbid", expectedRevision: goal.gameRevision }, "탈퇴계정");
    // 외부 탈퇴 트랜잭션이 저장된 판에서 계정 연결을 해제하고 방의 버전을 올린다.
    const persisted = JSON.parse(stored.state);
    persisted.roundAccounts[0][1] = null;
    stored = { state: JSON.stringify(persisted), version: stored.version + 1 };
    t.mock.timers.tick(roomRetentionMs + 1_000);
    await setImmediate();
    t.mock.timers.tick(6_000);
    await setImmediate();
    assert.equal(JSON.parse(stored.state).phase, "finished");
    assert.deepEqual(writtenRows.map(row => row.userId), ["남은계정"]);
    t.mock.timers.tick(10_000);
    await setImmediate();
    assert.equal(writtenRows.length, 1);
  });
}
