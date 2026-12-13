import "reflect-metadata";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { RoomsService } from "../dist/rooms/rooms.service.js";

// 인증 응답과 DB 커밋을 분리해 같은 방의 다른 접속·게임 타이머가 막히는지 검사한다.
const setup = async (t, identify, players) => {
  let persisted;
  const historyRows = [];
  const storage = {
    enabled: true,
    save: async (id, version, state, rows = []) => {
      assert.equal(version, persisted?.version ?? null);
      persisted = { version: (version ?? 0) + 1, state };
      historyRows.push(...rows);
      return persisted.version;
    },
  };
  const rooms = new RoomsService({ identify, pending: () => false }, storage);
  t.after(() => rooms.onModuleDestroy());
  const { roomId, viewerId } = await rooms.create("host", "방장");
  for (const session of players) await rooms.join(roomId, session, session);
  const goal = await rooms.withRoom(roomId, () =>
    rooms.setTargetScore(roomId, "host", { expectedRevision: 0, targetScore: 1 }));
  await rooms.start(roomId, "host", goal.gameRevision);
  return { rooms, roomId, hostId: viewerId, revision: goal.gameRevision, saved: () => JSON.parse(persisted.state), historyRows };
};

test("세 접속자의 인증이 동시에 지연되어도 방장 접속과 자동 마감이 유지된다", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const release = Promise.withResolvers();
  const requested = [];
  const identify = token => {
    requested.push(token);
    return release.promise;
  };
  const { rooms, roomId, hostId, revision, saved } = await setup(t, identify, ["둘", "셋"]);
  const first = await rooms.selectGame(roomId, "host", { gameId: "nunchi-number", expectedRevision: revision });
  t.mock.timers.tick(7_000);
  const polls = ["둘", "셋", "host"].map(session => rooms.heartbeat(roomId, session, "e".repeat(32), session));
  try {
    await setImmediate();
    assert.deepEqual(requested, ["둘", "셋", "host"]);
    // 기존 접속은 15초에 끝나지만 세 참가자 모두 7초 시점에 이미 갱신했다.
    t.mock.timers.tick(9_500);
    await setImmediate();
    assert.ok(saved().gameRevision > first.gameRevision, "인증 중에도 10초 마감 타이머가 결과 공개를 진행한다.");
  } finally {
    release.resolve(null);
  }
  for (const room of await Promise.all(polls)) {
    assert.equal(room.participants.length, 3);
    assert.equal(room.participants.find(member => member.isHost).id, hostId);
  }
});

test("새 판이 미확정 계정을 기다리는 동안 로그아웃하면 늦은 응답에 개인 전적을 주지 않는다", async t => {
  const delayed = Promise.withResolvers();
  const identify = async token => token === "이전 로그인" ? delayed.promise :
    { userId: "현재 방장 계정", expiresAt: Date.now() + 60_000 };
  const { rooms, roomId, revision, historyRows } = await setup(t, identify, ["친구"]);
  const oldPoll = rooms.heartbeat(roomId, "친구", "f".repeat(32), "이전 로그인");
  let roundOpened = false;
  const start = rooms.selectGame(roomId, "host", { gameId: "baskin-31", expectedRevision: revision }, "현재 로그인")
    .then(room => { roundOpened = true; return room; });
  try {
    await setImmediate();
    assert.equal(roundOpened, false);
    const logout = rooms.heartbeat(roomId, "친구", "f".repeat(32));
    let logoutComplete = false;
    void logout.then(() => { logoutComplete = true; });
    await setImmediate();
    assert.ok(logoutComplete, "늦은 인증을 기다리는 동안 최신 로그아웃은 완료된다.");
    await logout;
  } finally {
    delayed.resolve({ userId: "이전 계정", expiresAt: Date.now() + 60_000 });
  }
  await oldPoll;
  const { game } = await start;
  for (let last = 0; last <= 30; last += 3) {
    const player = last % 6 === 0 ? "host" : "친구";
    await rooms.withRoom(roomId, () => rooms.actInGame(roomId, game.roundId, player,
      { type: "say", expectedLastNumber: last, count: Math.min(3, 31 - last) }));
  }
  assert.deepEqual(historyRows.map(row => row.userId), ["현재 방장 계정"]);
});
