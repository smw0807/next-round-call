import assert from "node:assert/strict";
import { test } from "node:test";
import { baseUrl, createRoom, request, startGuest } from "./room-client.mjs";

test("세션 재확인과 동시 입장 재시도는 참가자, 닉네임, 방장 권한을 유지한다", async () => {
  const host = await startGuest();
  const guest = await startGuest();
  const room = await createRoom(host);
  const path = `/rooms/${room.roomId}`;
  const join = () => request(`${path}/join`, guest, { nickname: "친구", isHost: true });
  const responses = await Promise.all([join(), join()]);
  for (const response of responses) assert.equal(response.status, 200);
  const [first, retry] = await Promise.all(responses.map((response) => response.json()));
  assert.deepEqual(first, retry);
  assert.notEqual(first.viewerId, room.viewerId);
  assert.deepEqual(first.participants, [
    ...room.participants, { id: first.viewerId, nickname: "친구", isHost: false },
  ]);

  const sessionCheck = await request("/guest-session", guest, {});
  assert.equal(sessionCheck.status, 204);
  assert.ok(!sessionCheck.headers.has("set-cookie"));
  const repeatedJoin = await request(`${path}/join`, guest, { nickname: "다른 이름" });
  assert.deepEqual(await repeatedJoin.json(), first);

  const refreshedGuest = await request(path, guest);
  assert.deepEqual(await refreshedGuest.json(), first);
  const refreshedHost = await request(path, host);
  assert.deepEqual(await refreshedHost.json(), { ...first, viewerId: room.viewerId });
  assert.match(refreshedHost.headers.get("cache-control"), /no-store/);
});

test("다른 사이트에서 시작한 요청으로 게스트 쿠키가 교체되지 않는다", async () => {
  const response = await fetch(`${baseUrl}/guest-session`, {
    method: "POST",
    headers: { "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(response.status, 403);
  assert.ok(!response.headers.has("set-cookie"));
});

test("미입장 세션과 쿠키 없는 요청에는 참가자 목록을 반환하지 않는다", async () => {
  const host = await startGuest();
  const outsider = await startGuest();
  const room = await createRoom(host);
  await createRoom(outsider);
  const path = `/rooms/${room.roomId}`;
  for (const cookie of [undefined, outsider]) {
    const response = await request(path, cookie);
    assert.equal(response.status, 403);
    const error = await response.json();
    assert.ok(error.message.includes("입장"));
    assert.deepEqual(Object.keys(error).sort(), ["error", "message", "statusCode"]);
    assert.match(response.headers.get("cache-control"), /no-store/);
  }
  assert.equal((await request(`${path}/join`, undefined, { nickname: "친구" })).status, 403);
  assert.equal((await request("/rooms", undefined, { nickname: "방장" })).status, 403);
});

test("없는 방은 404이고 잘못된 닉네임으로는 참가자가 등록되지 않는다", async () => {
  const host = await startGuest();
  const guest = await startGuest();
  const room = await createRoom(host);
  const path = `/rooms/${room.roomId}`;
  assert.equal((await request("/rooms/missing")).status, 404);
  assert.equal((await request("/rooms/missing/join", guest, { nickname: "친구" })).status, 404);
  for (const nickname of ["   ", "별".repeat(13), "🌙".slice(0, 1), "하\n나", 1, null]) {
    const response = await request(`${path}/join`, guest, { nickname });
    assert.equal(response.status, 400);
    assert.ok((await response.json()).message.includes("닉네임"));
  }
  assert.equal((await request(path, guest)).status, 403);
  assert.deepEqual(await (await request(path, host)).json(), room);
  const valid = await request(`${path}/join`, guest, { nickname: "🌙".repeat(12) });
  assert.equal(valid.status, 200);
});

test("방장의 다른 탭이 열려 있거나 마지막 탭을 5초 안에 새로 열면 권한이 유지된다", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const host = await startGuest();
  const guest = await startGuest();
  const room = await createRoom(host);
  const path = `/rooms/${room.roomId}`;
  const originalHost = room.participants[0];
  const firstTab = { connectionId: "a".repeat(32) };
  const secondTab = { connectionId: "b".repeat(32) };
  await request(`${path}/join`, guest, { nickname: "친구" });
  const snapshot = await (await request(`${path}/presence`, guest, { connectionId: "c".repeat(32) })).json();
  for (const tab of [firstTab, secondTab]) {
    const response = await request(`${path}/presence`, host, tab);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).participants, snapshot.participants);
  }
  assert.equal((await request(`${path}/leave`, host, firstTab)).status, 204);
  now += 5_001;
  assert.deepEqual((await (await request(path, guest)).json()).participants, snapshot.participants);
  assert.equal((await request(`${path}/leave`, host, secondTab)).status, 204);
  // 먼저 보낸 접속 확인이 종료 알림 뒤에 도착해도 탭이 되살아나지 않는다.
  await request(`${path}/presence`, host, secondTab);
  now += 4_999;
  const afterClose = await (await request(path, guest)).json();
  assert.deepEqual(afterClose.participants, [snapshot.participants[1]]);
  const restored = await (await request(`${path}/presence`, host, { connectionId: "d".repeat(32) })).json();
  assert.equal(restored.viewerId, originalHost.id);
  assert.deepEqual(restored.participants, snapshot.participants);
});

test("마지막 탭 종료 5초 뒤 남아 있는 참가자의 입장 순서대로 방장 권한이 넘어간다", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const host = await startGuest();
  const room = await createRoom(host);
  const path = `/rooms/${room.roomId}`;
  const tab = { connectionId: "a".repeat(32) };
  const members = [];
  for (const nickname of ["자리 비움", "첫 후임", "다음 후임"]) {
    const cookie = await startGuest();
    const joined = await request(path + "/join", cookie, { nickname });
    assert.equal(joined.status, 200);
    members.push({ cookie, id: (await joined.json()).viewerId });
  }
  const [away, first, second] = members;
  for (const cookie of [away.cookie, host]) {
    assert.equal((await request(path + "/presence", cookie, tab)).status, 200);
    assert.equal((await request(path + "/leave", cookie, tab)).status, 204);
  }
  now += 4_999;
  assert.equal((await request(path + "/start", first.cookie, {})).status, 403);
  // 같은 종료 알림을 다시 보내도 인계 시간이 늦춰지지 않는다.
  assert.equal((await request(path + "/leave", host, tab)).status, 204);
  now += 1;
  const views = await Promise.all([second, first].map(async member => (await request(path, member.cookie)).json()));
  for (const view of views) {
    assert.deepEqual(view.participants.filter(p => p.isHost).map(p => p.id), [first.id]);
    assert.ok(view.gameRevision > room.gameRevision);
  }
  assert.equal(views[0].gameRevision, views[1].gameRevision);
  const goal = { expectedRevision: views[0].gameRevision, targetScore: 4 };
  assert.equal((await request(path + "/target-score", host, goal)).status, 403);
  assert.equal((await request(path + "/target-score", first.cookie, goal)).status, 200);
  assert.equal((await request(path + "/presence", first.cookie, tab)).status, 200);
  assert.equal((await request(path + "/leave", first.cookie, tab)).status, 204);
  now += 5_000;
  assert.equal((await request(path + "/start", first.cookie, {})).status, 403);
  assert.equal((await request(path + "/start", second.cookie, {})).status, 200);
  const returned = await (await request(path + "/join", host, { nickname: "복귀" })).json();
  assert.equal(returned.viewerId, room.viewerId);
  assert.deepEqual(returned.participants.filter(p => p.isHost).map(p => p.id), [second.id]);
  assert.equal(returned.targetScore, 4);
});

for (const recovery of ["presence", "join"]) {
  test(`종료 알림 없이 15초 만료 후 이전 방장의 ${recovery} 요청이 먼저 와도 권한이 넘어간다`, async t => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const host = await startGuest();
    const guest = await startGuest();
    const room = await createRoom(host);
    const path = `/rooms/${room.roomId}`;
    const tab = { connectionId: "a".repeat(32) };
    assert.equal((await request(path + "/presence", host, tab)).status, 200);
    const friend = await (await request(path + "/join", guest, { nickname: "친구" })).json();
    now += 14_999;
    const before = await (await request(path + "/presence", guest, tab)).json();
    assert.deepEqual(before.participants, friend.participants);
    now += 1;
    const restored = await (await request(`${path}/${recovery}`, host, recovery === "join" ? { nickname: "복귀" } : tab)).json();
    assert.equal(restored.viewerId, room.viewerId);
    assert.deepEqual(restored.participants.filter(p => p.isHost).map(p => p.id), [friend.viewerId]);
    assert.equal((await request(path + "/start", host, {})).status, 403);
  });
}

test("빈 방은 조회로 방장을 만들지 않고 다음으로 입장한 세션이 운영한다", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const former = await startGuest();
  const guest = await startGuest();
  const room = await createRoom(former);
  const path = `/rooms/${room.roomId}`;
  now += 15_001;
  const empty = await (await request(path, former)).json();
  assert.deepEqual(empty.participants, []);
  assert.equal((await request(path + "/start", former, {})).status, 403);
  assert.equal((await request(path, guest)).status, 403);
  const joined = await (await request(path + "/join", guest, { nickname: "새 참가자" })).json();
  assert.deepEqual(joined.participants, [{ id: joined.viewerId, nickname: "새 참가자", isHost: true }]);
  const returned = await (await request(path + "/presence", former, { connectionId: "b".repeat(32) })).json();
  assert.deepEqual(returned.participants.filter(p => p.isHost).map(p => p.id), [joined.viewerId]);
});

test("종료 알림이 누락되면 만료되고 복구된 탭은 원래 신원을 사용한다", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const host = await startGuest();
  const guest = await startGuest();
  const room = await createRoom(host);
  const path = `/rooms/${room.roomId}`;
  const hostTab = { connectionId: "a".repeat(32) };
  const guestTab = { connectionId: "b".repeat(32) };
  await request(`${path}/join`, guest, { nickname: "친구" });
  const first = await (await request(`${path}/presence`, guest, guestTab)).json();
  now += 10_000;
  await request(`${path}/presence`, host, hostTab);
  // 단순 조회는 종료된 브라우저의 접속 시간을 연장할 수 없다.
  await request(path, guest);
  now += 5_000;
  const expired = await (await request(path, host)).json();
  assert.deepEqual(expired.participants, room.participants);
  const restored = await (await request(`${path}/presence`, guest, guestTab)).json();
  assert.deepEqual(restored, first);
});

test("미참가자는 접속을 변경할 수 없고 참가자도 다른 세션의 탭을 닫을 수 없다", async () => {
  const host = await startGuest();
  const guest = await startGuest();
  const room = await createRoom(host);
  const path = `/rooms/${room.roomId}`;
  const hostTab = { connectionId: "a".repeat(32) };
  const guestTab = { connectionId: "b".repeat(32) };
  await request(`${path}/presence`, host, hostTab);
  for (const action of ["presence", "leave"]) {
    assert.equal((await request(`${path}/${action}`, undefined, hostTab)).status, 403);
    assert.equal((await request(`${path}/${action}`, guest, hostTab)).status, 403);
    assert.equal((await request(`${path}/${action}`, host, { connectionId: [] })).status, 400);
    assert.equal((await request(`/rooms/missing/${action}`, guest, guestTab)).status, 404);
  }
  await request(`${path}/join`, guest, { nickname: "친구" });
  await request(`${path}/presence`, guest, guestTab);
  await request(`${path}/leave`, guest, hostTab);
  const afterLeave = await (await request(path, host)).json();
  assert.deepEqual(afterLeave.participants.map(({ nickname }) => nickname), ["방장", "친구"]);
});

test("게임 시작 권한은 해당 방의 방장 세션으로 확인한다", async () => {
  const host = await startGuest();
  const guest = await startGuest();
  const otherHost = await startGuest();
  const room = await createRoom(host);
  await createRoom(otherHost);
  const path = `/rooms/${room.roomId}`;
  await request(`${path}/join`, guest, { nickname: "친구" });

  // 폼 전송 형식은 방장의 유효한 쿠키가 있어도 시작 동작을 수행하지 않는다.
  const formRequest = await fetch(`${baseUrl}${path}/start`, {
    method: "POST",
    headers: { cookie: host },
    body: new URLSearchParams(),
  });
  assert.equal(formRequest.status, 415);
  for (const cookie of [undefined, otherHost, guest]) {
    const response = await request(`${path}/start`, cookie, { isHost: true, viewerId: room.viewerId });
    assert.equal(response.status, 403);
    assert.ok(!("participants" in await response.json()));
  }
  assert.equal((await (await request(path, host)).json()).phase, "waiting");
  assert.equal((await request("/rooms/missing/start", host, {})).status, 404);
});

test("목표 점수는 대기 중인 방장만 저장하고 다른 탭에서 본 이전 값으로 시작할 수 없다", async () => {
  const host = await startGuest();
  const guest = await startGuest();
  const outsider = await startGuest();
  const room = await createRoom(host);
  assert.equal(room.targetScore, 3);
  assert.deepEqual(room.finalWinnerIds, []);
  const path = `/rooms/${room.roomId}`;
  const endpoint = path + "/target-score";
  const save = (cookie, targetScore, expectedRevision = room.gameRevision) =>
    request(endpoint, cookie, { targetScore, expectedRevision, isHost: true });
  await request(path + "/join", guest, { nickname: "친구" });
  for (const unauthorized of [guest, outsider, undefined]) {
    const response = await save(unauthorized, 1);
    assert.equal(response.status, 403);
    assert.ok(!("leaderboard" in (await response.json())));
  }
  const form = await fetch(baseUrl + endpoint, {
    method: "POST", headers: { cookie: host }, body: new URLSearchParams({ targetScore: "1" }),
  });
  assert.equal(form.status, 415);
  for (const invalid of [0, -2, 1.5, "2", null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await save(host, invalid)).status, 400);
  }
  assert.equal((await request(endpoint, host, { targetScore: 1 })).status, 400);
  const attempts = await Promise.all([save(host, 2), save(host, 5)]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409]);
  const saved = await attempts.find(response => response.ok).json();
  assert.ok([2, 5].includes(saved.targetScore));
  assert.equal(saved.gameRevision, room.gameRevision + 1);
  assert.equal((await (await request(path, guest)).json()).targetScore, saved.targetScore);
  assert.equal((await request(path + "/start", host, { expectedRevision: room.gameRevision })).status, 409);
  const started = await request(path + "/start", host, { expectedRevision: saved.gameRevision });
  assert.equal(started.status, 200);
  assert.equal((await started.json()).targetScore, saved.targetScore);
  assert.equal((await save(host, 1, saved.gameRevision)).status, 409);
  const separateRoom = await createRoom(host);
  assert.equal(separateRoom.targetScore, 3);
  assert.deepEqual(separateRoom.finalWinnerIds, []);

  // 두 탭에서 저장과 시작을 동시에 누르면 먼저 확정된 동작만 반영된다.
  const separatePath = `/rooms/${separateRoom.roomId}`;
  const revision = { expectedRevision: separateRoom.gameRevision };
  const [write, start] = await Promise.all([
    request(separatePath + "/target-score", host, { targetScore: 1, ...revision }),
    request(separatePath + "/start", host, revision),
  ]);
  assert.deepEqual([write.status, start.status].sort(), [200, 409]);
  const current = await (await request(separatePath, host)).json();
  assert.equal(current.phase, start.ok ? "playing" : "waiting");
  assert.equal(current.targetScore, write.ok ? 1 : 3);
});

test("방장의 동시 시작 요청은 같은 진행 상태를 반환하고 입장·재접속 후에도 유지된다", async () => {
  const host = await startGuest();
  const guest = await startGuest();
  const room = await createRoom(host);
  const path = `/rooms/${room.roomId}`;
  const start = () => request(`${path}/start`, host, {});

  // 방장이 혼자 시작하거나 다른 탭에서 동시에 눌러도 한 번만 전환된다.
  const started = { ...room, phase: "playing" };
  for (const response of await Promise.all([start(), start()])) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), started);
  }
  assert.deepEqual(await (await request(path, host)).json(), started);
  const joined = await (await request(`${path}/join`, guest, { nickname: "친구" })).json();
  assert.equal(joined.phase, "playing");
  const connection = { connectionId: "d".repeat(32) };
  assert.deepEqual(await (await request(`${path}/presence`, guest, connection)).json(), joined);
  assert.equal((await request(`${path}/leave`, guest, connection)).status, 204);
  const reconnected = await request(`${path}/presence`, guest, { connectionId: "e".repeat(32) });
  assert.deepEqual(await reconnected.json(), joined);
  assert.equal((await request(`${path}/start`, guest, {})).status, 403);
  assert.deepEqual(await (await start()).json(), { ...joined, viewerId: room.viewerId });
});

test("게임 선택은 대기실에 공유되고 방장이 시작을 확정할 때 접속 중인 참가자로 첫 판을 연다", async () => {
  const [host, guest] = await Promise.all([startGuest(), startGuest()]);
  const initial = await createRoom(host);
  const path = `/rooms/${initial.roomId}`;
  const selection = { gameId: "liar", expectedRevision: initial.gameRevision };
  const select = (session, input) => request(path + "/game-selection", session, input);
  const start = (session, input) => request(path + "/games", session, input);

  assert.equal(initial.pendingGame, null);
  assert.equal((await start(host, selection)).status, 409);
  assert.equal((await select(guest, selection)).status, 403);
  assert.equal((await select(host, { ...selection, gameId: "unknown" })).status, 400);
  const selected = await (await select(host, selection)).json();
  assert.deepEqual(selected.pendingGame, { gameId: "liar", targetScore: 3 });
  assert.equal(selected.phase, "waiting");
  assert.equal(selected.game, null);
  assert.equal(selected.matchGameId, null);
  const joined = await (await request(path + "/join", guest, { nickname: "친구" })).json();
  assert.deepEqual(joined.pendingGame, selected.pendingGame);
  assert.equal((await select(guest, { ...selection, expectedRevision: selected.gameRevision })).status, 403);
  assert.equal((await start(host, { ...selection, expectedRevision: selected.gameRevision })).status, 409);
  assert.equal((await select(host, { gameId: "one-more-card", expectedRevision: initial.gameRevision })).status, 409);

  const replaced = await (await select(host, { gameId: "baskin-31", expectedRevision: selected.gameRevision })).json();
  const goal = await (await request(path + "/target-score", host, { targetScore: 5, expectedRevision: replaced.gameRevision })).json();
  assert.deepEqual(goal.pendingGame, { gameId: "baskin-31", targetScore: 5 });
  assert.deepEqual((await (await request(path, guest)).json()).pendingGame, goal.pendingGame);
  assert.equal((await start(host, { gameId: "baskin-31", expectedRevision: replaced.gameRevision })).status, 409);
  assert.equal((await start(host, { gameId: "one-more-card", expectedRevision: goal.gameRevision })).status, 409);
  const confirm = { gameId: "baskin-31", expectedRevision: goal.gameRevision };
  assert.equal((await start(guest, confirm)).status, 403);
  const results = await Promise.all([start(host, confirm), start(host, confirm)]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  const opened = await (await request(path, guest)).json();
  assert.equal(opened.phase, "playing");
  assert.equal(opened.pendingGame, null);
  assert.equal(opened.game.kind, "baskin-31");
  assert.deepEqual(opened.game.players.map(player => player.id), [initial.viewerId, joined.viewerId]);
  assert.equal((await select(host, { gameId: "liar", expectedRevision: opened.gameRevision })).status, 409);
});
