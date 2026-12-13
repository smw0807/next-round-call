import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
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
    await rooms.start(roomId, "host", goal.gameRevision, "로그인");
    const { game } = await rooms.selectGame(roomId, "host", {
      gameId: "baskin-31", expectedRevision: goal.gameRevision,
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
