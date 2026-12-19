import { isLocalEndpoint } from "./local-endpoint.mjs";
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

// 테스트에서 만든 방과 세션만 정리하고 같은 DB를 사용하는 새 API 프로세스로 교체한다.
const restartFixture = async t => {
  const databaseUrl = process.env.ROOM_TEST_DATABASE_URL;
  assert.ok(isLocalEndpoint(databaseUrl, ["postgres:", "postgresql:"]), "마이그레이션을 적용한 로컬 검증 DB를 지정해 주세요.");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: historyDatabaseUrl(databaseUrl) }) });
  const directory = await mkdtemp(join(tmpdir(), "nrc-room-restart-"));
  let server;
  const roomIds = [];
  const digests = [];
  t.after(async () => {
    try {
      await server?.stop();
      await db.storedRoom.deleteMany({ where: { id: { in: roomIds } } });
      if (digests.length) await db.guestSession.deleteMany({ where: { digest: { in: digests } } });
    } finally {
      await db.$disconnect();
      await rm(directory, { recursive: true, force: true });
    }
  });
  const restart = async (downMs = 0) => {
    await server?.stop();
    if (downMs) await delay(downMs);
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
  const createRoom = async host => {
    const response = await request("/rooms", host, { nickname: "검증방장" });
    assert.equal(response.status, 201);
    const initial = await response.json();
    roomIds.push(initial.roomId);
    const path = "/rooms/" + initial.roomId;
    const read = async (suffix, cookie, input) => {
      const response = await request(path + suffix, cookie, input);
      assert.equal(response.status, 200, suffix || "방 조회");
      return response.json();
    };
    const online = cookie => read("/presence", cookie, { connectionId: randomBytes(16).toString("hex") });
    return { path, initial, online, read };
  };
  return { restart, request, issueGuest, createRoom, db, digests };
};

test("베스킨라빈스31을 강제 재시작 전의 차례에서 마치고 점수와 결과를 한 번만 반영한다", async t => {
  const { restart, request, issueGuest, createRoom, db, digests } = await restartFixture(t);
  const [host, guest, outsider] = await Promise.all([issueGuest(), issueGuest(), issueGuest()]);
  const { initial, path, read, online } = await createRoom(host);
  const { roomId } = initial;
  const select = state => read("/games", host, { gameId: "baskin-31", expectedRevision: state.gameRevision });
  const turns = game => "/games/" + game.roundId + "/actions";
  // 두 명이 3개씩 부르면 31은 첫 번째 참가자 차례다.
  const finishRound = async game => {
    const suffix = turns(game);
    for (let turn = game.moves.length; turn < 10; turn++) {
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
  const before = await read(turns(incomplete.game), host, { type: "say", expectedLastNumber: 0, count: 3 });
  await restart();
  await online(host);
  const resumed = await online(guest);
  assert.equal(resumed.matchNumber, 1);
  assert.equal(resumed.matchGameId, "baskin-31");
  assert.deepEqual(resumed.game, before.game);
  assert.equal(resumed.gameRevision, before.gameRevision);
  assert.deepEqual(resumed.leaderboard, first.leaderboard);
  assert.deepEqual(resumed.matchLeaderboard, first.matchLeaderboard);
  assert.equal((await request(path + turns(incomplete.game), host, { type: "say", expectedLastNumber: 0, count: 3 })).status, 409);
  const finished = await finishRound(resumed.game);
  assert.equal(finished.phase, "finished");
  assert.deepEqual(finished.finalWinnerIds, [guestId]);
  assert.equal(finished.matchHistory.length, 1);
  assert.equal(finished.leaderboard.find(row => row.id === guestId).score, 2);
  await restart();
  await online(host);
  const restored = await online(guest);
  assert.equal(restored.phase, "finished");
  assert.deepEqual(restored.game, finished.game);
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

// 각 방을 서로 다른 게임으로 열고 동일한 세션이 여러 재시작을 거쳐 원래 자리에 돌아오는지 확인한다.
test("네 미니게임에서 비공개 제출과 차례가 유지되고 시간제 게임은 접속 없이 마감을 재개한다", async t => {
  const { restart, request, issueGuest, createRoom, db } = await restartFixture(t);
  const [host, friend, third, spectator, outsider] = await Promise.all(Array.from({ length: 5 }, issueGuest));
  const seats = [host, friend, third];
  const openGame = async gameId => {
    const room = await createRoom(host);
    await room.read("/join", friend, { nickname: "친구" });
    await room.read("/join", third, { nickname: "셋째" });
    const goal = await room.read("/target-score", host, { targetScore: 1, expectedRevision: 0 });
    await room.read("/start", host, { expectedRevision: goal.gameRevision });
    const { game } = await room.read("/games", host, { gameId, expectedRevision: goal.gameRevision });
    await room.read("/join", spectator, { nickname: "관전자" });
    const actions = "/games/" + game.roundId + "/actions";
    return { ...room, game, actions, act: (seat, body) => room.read(actions, seat, body) };
  };

  const liar = await openGame("liar");
  for (const seat of seats) await liar.act(seat, { type: "clue", text: "힌트" });
  await liar.act(host, { type: "vote", targetId: liar.game.players[1].id });
  const beforeVotes = await Promise.all([...seats, spectator].map(seat => liar.read("", seat)));

  const card = await openGame("one-more-card");
  const choice = { type: "choose", expeditionNumber: 1, cardNumber: 1, choice: "leave" };
  await card.act(host, choice);
  const auction = await openGame("oddbid");
  const bid = { type: "bid", auctionId: auction.game.auctionId, amount: 10 };
  const firstBid = await auction.act(host, bid);
  const number = await openGame("nunchi-number");
  const pick = { type: "pick", turnNumber: 1, number: 2 };
  await number.act(host, pick);
  await restart();

  const resumedPick = (await number.online(host)).game;
  assert.equal(resumedPick.roundId, number.game.roundId);
  assert.equal(resumedPick.endsAt, number.game.endsAt);
  assert.equal(resumedPick.myPick, 2);
  assert.equal((await number.online(spectator)).game.myPick, null);
  assert.equal((await number.act(host, pick)).game.submittedCount, 1);
  await number.online(friend);
  await number.act(friend, { ...pick, number: 3 });

  const resumedAuction = (await auction.online(host)).game;
  for (const key of ["roundId", "auctionId", "endsAt", "item", "myMission"]) {
    assert.deepEqual(resumedAuction[key], firstBid.game[key]);
  }
  assert.equal(resumedAuction.highestBid, 10);
  assert.equal((await auction.online(spectator)).game.myMission, null);
  await auction.online(friend);
  const nextBid = await auction.act(friend, { ...bid, amount: 15 });

  for (const [index, seat] of [...seats, spectator].entries()) {
    assert.deepEqual((await liar.online(seat)).game, beforeVotes[index].game);
  }
  assert.equal((await request(liar.path, outsider)).status, 403);
  assert.equal((await request(liar.path + liar.actions, spectator, { type: "vote", targetId: liar.game.players[0].id })).status, 403);
  await liar.act(friend, { type: "vote", targetId: liar.game.players[2].id });
  const voted = await liar.act(third, { type: "vote", targetId: liar.game.players[0].id });
  assert.equal(voted.game.result.reason, "tie");
  assert.equal(voted.phase, "finished");

  const resumedCard = (await card.online(host)).game;
  assert.equal(resumedCard.roundId, card.game.roundId);
  assert.deepEqual(resumedCard.cards, card.game.cards);
  assert.equal(resumedCard.myChoice, "leave");
  assert.equal((await card.online(spectator)).game.myChoice, null);
  assert.equal((await card.act(host, choice)).game.submittedCount, 1);
  for (const seat of [friend, third]) {
    await card.online(seat);
    await card.act(seat, choice);
  }
  assert.equal((await card.read("", host)).game.expeditionNumber, 2);

  // 서버가 꺼져 있는 동안 첫 경매·숫자 선택이 마감된다. 방 API에 요청하지 않고 DB에서 자동 진행을 관찰한다.
  await restart(Math.max(0, Math.max(nextBid.game.endsAt, number.game.endsAt + 7_000) - Date.now() + 200));
  const saved = async room => JSON.parse((await db.storedRoom.findUniqueOrThrow({
    where: { id: room.initial.roomId },
  })).state);
  for (let i = 0; i < 100; i++) {
    if ((await saved(auction)).game.lotResults.length && (await saved(number)).game.rounds.length) break;
    await delay(100);
  }
  assert.equal((await saved(auction)).game.lotResults[0]?.price, 15, "방 조회 없이 낙찰을 저장한다");
  assert.equal((await saved(number)).game.rounds[0]?.winnerId, number.game.players[0].id, "방 조회 없이 숫자 승자를 저장한다");
  const afterAuction = (await auction.read("", host)).game;
  assert.equal(afterAuction.lotResults[0].price, 15);
  assert.equal(afterAuction.lotResults[0].winnerId, afterAuction.players[1].id);
  assert.equal(afterAuction.players[1].coins, 85);
  const afterNumber = (await number.read("", host)).game;
  assert.equal(afterNumber.rounds[0].winnerId, number.game.players[0].id);
  // 마지막 낙찰 공개가 끝나기 직전에 다시 켠다. 지난 단계들을 처리한 뒤 브라우저 없이 최종 정산해야 한다.
  const auctionFinishesAt = nextBid.game.endsAt + 4 * (25_000 + 4_000) + 4_000;
  await restart(Math.max(0, auctionFinishesAt - Date.now() - 2_000));
  for (let i = 0; i < 150; i++) {
    if ((await saved(auction)).phase === "finished" && (await saved(number)).phase === "finished") break;
    await delay(100);
  }
  const auctionResult = await saved(auction);
  const numberResult = await saved(number);
  assert.equal(auctionResult.phase, "finished");
  assert.equal(numberResult.phase, "finished");
  assert.deepEqual(numberResult.finalWinnerIds, [number.game.players[0].id]);
  for (const result of [auctionResult, numberResult]) {
    assert.equal(result.matchHistory.length, 1);
    for (const member of result.members) {
      assert.equal(member.totalScore, Number(result.finalWinnerIds.includes(member.participant.id)));
    }
  }
  await restart();
  assert.deepEqual((await auction.read("", host)).matchHistory, auctionResult.matchHistory);
  assert.deepEqual((await number.read("", host)).matchHistory, numberResult.matchHistory);
  assert.deepEqual((await liar.read("", friend)).matchHistory, voted.matchHistory);
});
