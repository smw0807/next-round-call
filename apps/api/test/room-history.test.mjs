import assert from "node:assert/strict";
import { test } from "node:test";
import { ServiceUnavailableException } from "@nestjs/common";
import { AccountHistoryService } from "../dist/account-history/account-history.service.js";
import { MatchAccounts } from "../dist/rooms/match-accounts.js";
import { baseUrl, startGuest } from "./room-client.mjs";

// 인증 검증과 영속 큐 경계만 대체하고 방 생성부터 종료까지는 실제 Nest HTTP 경로를 통과한다.
const captureHistory = (t) => {
  const batches = [];
  const service = AccountHistoryService.prototype;
  t.mock.method(service, "identify", async authorization => ({
    userId: authorization.slice("Bearer ".length), expiresAt: Date.now() + 60_000,
  }));
  t.mock.method(service, "enqueue", rows => batches.push(rows));
  t.mock.method(service, "pending", () => true);
  return batches;
};

// 각 참가자의 독립 방 쿠키와 현재 계정으로 게임 API를 요청한다.
const send = (path, player, body) => fetch(baseUrl + path, {
  method: body === undefined ? "GET" : "POST",
  headers: {
    cookie: player.cookie,
    ...(player.account ? { authorization: "Bearer " + player.account } : {}),
    ...(body === undefined ? {} : { "Content-Type": "application/json" }),
  },
  body: JSON.stringify(body),
});

// HTTP 실패가 상태 스냅샷처럼 사용되지 않도록 바로 확인한다.
const stateOf = async (request) => {
  const response = await request;
  assert.ok(response.ok, `HTTP ${response.status}`);
  return response.json();
};

// 세션 세 개로 같은 방에 입장하고 목표 1점을 설정한다.
const setupRoom = async (accounts) => {
  const players = [];
  let path;
  for (const [i, account] of accounts.entries()) {
    const player = { cookie: await startGuest(), account, nickname: "별" + i };
    const state = await stateOf(send(path ? path + "/join" : "/rooms", player, { nickname: player.nickname }));
    players.push({ ...player, id: state.viewerId });
    path = "/rooms/" + state.roomId;
  }
  const [host] = players;
  const goal = await stateOf(send(path + "/target-score", host, { expectedRevision: 0, targetScore: 1 }));
  await stateOf(send(path + "/start", host, { expectedRevision: goal.gameRevision }));
  const select = async () => {
    const { gameRevision } = await stateOf(send(path, host));
    return stateOf(send(path + "/games", host, { gameId: "liar", expectedRevision: gameRevision }));
  };
  const presence = player => stateOf(send(path + "/presence", player, { connectionId: "e".repeat(32) }));
  return { path, host, players, select, presence };
};

// 순환 투표로 마지막 표가 들어오면 결과가 확정되도록 준비한다.
const lastVoteOf = async ({ path, players }, game) => {
  const actions = path + "/games/" + game.roundId + "/actions";
  for (const player of players) await stateOf(send(actions, player, { type: "clue", text: "오늘의 힌트" }));
  for (let index = 0; index < players.length - 1; index++) {
    await stateOf(send(actions, players[index], { type: "vote", targetId: players[index + 1].id }));
  }
  return () => send(actions, players.at(-1), { type: "vote", targetId: players[0].id });
};

test("로그인 확인을 기다리던 게임 시작 요청은 방장이 바뀌면 거절된다", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const host = { cookie: await startGuest() };
  const friend = { cookie: await startGuest() };
  const room = await stateOf(send("/rooms", host, { nickname: "방장" }));
  const path = "/rooms/" + room.roomId;
  await stateOf(send(path + "/join", friend, { nickname: "친구" }));
  const tab = { connectionId: "f".repeat(32) };
  await stateOf(send(path + "/presence", host, tab));
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.mock.method(AccountHistoryService.prototype, "identify", () => {
    entered.resolve();
    return release.promise;
  });
  // 이전 화면의 요청은 상태 번호가 없어도 인증 확인 뒤 현재 방장을 다시 검사해야 한다.
  const pending = send(path + "/start", { ...host, account: "host-account" }, {});
  await entered.promise;
  assert.equal((await send(path + "/leave", host, tab)).status, 204);
  now += 5_000;
  release.resolve({ userId: "host-account", expiresAt: now + 60_000 });
  assert.equal((await pending).status, 403);
  const current = await stateOf(send(path, friend));
  assert.equal(current.phase, "waiting");
  assert.deepEqual(current.participants.filter(p => p.isHost).map(p => p.id), [current.viewerId]);
  assert.equal((await send(path + "/start", friend, {})).status, 200);
});

test("최초 입장의 인증 확인이 실패하면 참가자·순위에 남지 않고 다른 사람은 정상적으로 게임을 시작한다", async t => {
  captureHistory(t);
  const room = await setupRoom([null, null, null]);
  const applicant = { cookie: await startGuest(), account: "delayed" };
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  AccountHistoryService.prototype.identify.mock.mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    throw new ServiceUnavailableException("테스트 계정 확인 실패");
  });
  const before = await stateOf(send(room.path, room.host));
  const attempt = send(room.path + "/join", applicant, { nickname: "첫 시도" });
  await entered.promise;
  const during = await stateOf(send(room.path, room.host));
  const duringAccess = await send(room.path, applicant);
  release.resolve();
  assert.equal((await attempt).status, 503);
  assert.equal(duringAccess.status, 403);
  assert.equal((await send(room.path, applicant)).status, 403);
  const after = await stateOf(send(room.path, room.host));
  for (const state of [during, after]) {
    assert.deepEqual(state.participants, before.participants);
    assert.deepEqual(state.matchLeaderboard, before.matchLeaderboard);
    assert.deepEqual(state.leaderboard, before.leaderboard);
  }
  assert.deepEqual((await room.select()).game.players.map(p => p.id), room.players.map(p => p.id));
  const retry = await stateOf(send(room.path + "/join", applicant, { nickname: "다시 입장" }));
  assert.equal(retry.game.role, "spectator");
  assert.equal(retry.participants.at(-1).nickname, "다시 입장");
  assert.equal(retry.participants.length, 4);
});

test("같은 세션의 두 탭이 동시에 입장하면 첫 성공 닉네임과 최신 계정으로 한 자리만 생성한다", async t => {
  const batches = captureHistory(t);
  const room = await setupRoom([null, null, null]);
  const guest = { cookie: await startGuest(), account: null };
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  AccountHistoryService.prototype.identify.mock.mockImplementationOnce(async () => {
    entered.resolve();
    return release.promise;
  });
  const slow = send(room.path + "/join", { ...guest, account: "before-logout" }, { nickname: "로그인" });
  await entered.promise;
  const first = await stateOf(send(room.path + "/join", guest, { nickname: "게스트" }));
  release.resolve({ userId: "before-logout", expiresAt: Date.now() + 60_000 });
  const late = await stateOf(slow);
  assert.equal(late.viewerId, first.viewerId);
  assert.equal(late.participants.length, 4);
  assert.equal(late.participants.at(-1).nickname, "게스트");
  room.players.push({ ...guest, id: first.viewerId });
  const { game } = await room.select();
  const vote = await lastVoteOf(room, game);
  await stateOf(vote());
  assert.deepEqual(batches, []);
});

test("첫 완료 판의 계정만 저장하고 게스트·관전·중단·도중 계정 전환을 구분한다", async t => {
  const batches = captureHistory(t);
  const room = await setupRoom(["first-account", "second-account", null]);
  const [host, second, guest] = room.players;
  const cancelled = await room.select();
  await stateOf(send(room.path + "/games/" + cancelled.game.roundId + "/actions", host, { type: "cancel" }));
  host.account = "host-account";
  const { game } = await room.select();
  host.account = "later-account";
  second.account = null;
  guest.account = "mid-round-login";
  await Promise.all(room.players.map(room.presence));

  const spectator = { account: "spectator-account", cookie: await startGuest() };
  assert.equal((await send(room.path, spectator)).status, 403);
  const joined = await stateOf(send(room.path + "/join", spectator, { nickname: "관전" }));
  assert.equal(joined.game.role, "spectator");
  const vote = await lastVoteOf(room, game);
  const settled = await stateOf(vote());
  assert.equal(settled.phase, "finished");
  assert.equal((await vote()).status, 409);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 2);
  for (const [userId, player] of [["host-account", host], ["second-account", second]]) {
    const row = batches[0].find(record => record.userId === userId);
    assert.equal(row.roomId, settled.roomId);
    assert.equal(row.matchNumber, 1);
    assert.equal(row.gameId, "liar");
    assert.equal(row.won, settled.finalWinnerIds.includes(player.id));
    assert.equal(row.score, settled.matchLeaderboard.find(entry => entry.id === player.id).score);
    assert.ok(Number.isFinite(Date.parse(row.finishedAt)));
  }
  assert.equal((await stateOf(send(room.path, host))).historyNotice, null);
  assert.equal((await stateOf(send(room.path, spectator))).historyNotice, null);
});

test("두 자리의 같은 계정은 한 건만 저장하고 저장 실패 후에도 같은 시간·점수로 재정산한다", async t => {
  const batches = captureHistory(t);
  const room = await setupRoom(["shared-account", "shared-account", "other-account"]);
  const duplicate = room.players[1];
  const { game } = await room.select();
  const vote = await lastVoteOf(room, game);
  AccountHistoryService.prototype.enqueue.mock.mockImplementationOnce(rows => {
    batches.push(rows);
    throw new ServiceUnavailableException("테스트 저장 실패");
  });
  assert.equal((await vote()).status, 503);
  const result = await stateOf(send(room.path, duplicate));
  assert.equal(result.phase, "finished");
  assert.match(result.historyNotice, /별0\(입장 1번\)/);
  assert.equal((await stateOf(send(room.path, { ...duplicate, account: null }))).historyNotice, null);
  assert.match((await stateOf(send(room.path, room.host))).historyNotice, /저장/);
  assert.equal((await vote()).status, 409);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches[0], batches[1]);
  assert.equal(batches[1].length, 2);
  const kept = batches[1].find(row => row.userId === "shared-account");
  assert.equal(kept.won, result.finalWinnerIds.includes(room.host.id));
  assert.equal(kept.score, result.matchLeaderboard.find(row => row.id === room.host.id).score);
  assert.deepEqual(result.matchLeaderboard.map(row => row.score), [1, 0, 0]);
});

test("늦은 로그인 확인이나 만료된 계정이 새 판의 게스트 전적을 가져가지 않는다", async t => {
  const batches = captureHistory(t);
  const room = await setupRoom(["host", null, null]);
  const [, late, expired] = room.players;
  const entered = Promise.withResolvers();
  const verified = Promise.withResolvers();
  AccountHistoryService.prototype.identify.mock.mockImplementationOnce(async () => {
    entered.resolve();
    return verified.promise;
  });
  const pending = room.presence({ ...late, account: "old-account" });
  await entered.promise;
  await room.presence(late);
  verified.resolve({ userId: "old-account", expiresAt: Date.now() + 60_000 });
  await pending;
  AccountHistoryService.prototype.identify.mock.mockImplementationOnce(async () => ({
    userId: "expired-account", expiresAt: Date.now() - 1,
  }));
  await room.presence({ ...expired, account: "expired-account" });
  const { game } = await room.select();
  const vote = await lastVoteOf(room, game);
  await stateOf(vote());
  assert.deepEqual(batches.flat().map(row => row.userId), ["host"]);
});

test("경기 중 처음 완료한 판의 계정이 나중 판보다 우선하고 0점 패배·공동 우승을 각각 집계한다", () => {
  const ownership = new MatchAccounts();
  ownership.includeCompletedRound(new Map([["B", "user"], ["E", "else"], ["C", null]]));
  ownership.includeCompletedRound(new Map([["A", "user"], ["B", "switched"], ["C", "late"], ["D", "other"]]));
  const standings = ["A", "B", "C", "D", "E", "관전"].map((id, i) => ({
    id, nickname: id, memberNumber: i + 1, score: ["A", "D", "E"].includes(id) ? 3 : 0,
  }));
  const rows = ownership.results({ roomId: "방", matchNumber: 1, gameId: "liar", finishedAt: "종료" },
    standings, ["A", "D", "E"]);
  assert.deepEqual(rows.map(({ userId, won, score }) => [userId, won, score]),
    [["user", false, 0], ["other", true, 3], ["else", true, 3]]);
});

for (const sharedFirst of [false, true]) {
  test(`OddBid 5회 완료 후 ${sharedFirst ? "공동 1위 둘" : "단독 1위"}에게만 방 점수와 개인 전적을 한 번 반영한다`, async t => {
    const batches = captureHistory(t);
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const room = await setupRoom(["auction-host", "auction-two", "auction-three"]);
    const { path, players, host } = room;
    const initial = await stateOf(send(path, host));
    const select = { gameId: "oddbid", expectedRevision: initial.gameRevision };
    assert.equal((await send(path + "/games", players[1], select)).status, 403);
    const { game } = await stateOf(send(path + "/games", host, select));
    const actions = path + "/games/" + game.roundId + "/actions";
    const views = await Promise.all(players.map(player => stateOf(send(path, player))));
    const missions = views.map(view => view.game.myMission);
    assert.equal(new Set(missions.map(mission => mission.id)).size, 3);
    for (const [i, view] of views.entries()) {
      assert.deepEqual(view.game.standings, []);
      for (const [j, mission] of missions.entries()) {
        if (i !== j) assert.ok(!JSON.stringify(view.game).includes(JSON.stringify(mission)));
      }
    }
    const outsider = { cookie: await startGuest(), account: "spectator" };
    assert.equal((await send(path, outsider)).status, 403);
    const spectator = await stateOf(send(path + "/join", outsider, { nickname: "관전" }));
    assert.equal(spectator.game.myMission, null);
    const bid = { type: "bid", auctionId: game.auctionId, amount: sharedFirst ? 100 : 5 };
    assert.equal((await send(actions, outsider, bid)).status, 403);
    // 100코인을 모두 쓰고 목표 수집품도 얻지 못하면 나머지 두 명이 100점 공동 1위가 된다.
    const bidder = players[missions.findIndex(mission => mission.targetItem !== game.item.id)];
    const accepted = await stateOf(send(actions, bidder, bid));
    assert.equal(accepted.game.highestBidderId, bidder.id);
    assert.deepEqual((await stateOf(send(path, bidder))).game.myMission, missions[players.indexOf(bidder)]);
    const winners = players.filter(player => sharedFirst ? player !== bidder : player === bidder);
    now = accepted.game.endsAt + 4 * (25_000 + 4_000);
    // 마지막 물건까지 낙찰된 뒤에는 방장이 결과를 확인하고 정산을 취소할 수 없다.
    const reveal = await room.presence(host);
    assert.equal(reveal.game.stage, "reveal");
    assert.equal(reveal.game.lotResults.length, 5);
    assert.equal(reveal.game.lotResults[0].price, bid.amount);
    assert.ok(reveal.leaderboard.every(row => row.score === 0));
    assert.deepEqual(batches, []);
    assert.equal((await send(actions, host, { type: "cancel" })).status, 409);
    now += 4_000;
    const [final, repeated] = await Promise.all(players.slice(0, 2).map(p => stateOf(send(path, p))));
    assert.equal(final.phase, "finished");
    assert.deepEqual(new Set(final.finalWinnerIds), new Set(winners.map(p => p.id)));
    assert.deepEqual(final.matchLeaderboard, repeated.matchLeaderboard);
    for (const board of [final.matchLeaderboard, final.leaderboard]) {
      for (const entry of board) assert.equal(entry.score, Number(final.finalWinnerIds.includes(entry.id)));
    }
    assert.equal(final.previousResult.kind, "oddbid");
    assert.deepEqual(final.previousResult.standings, final.game.standings);
    assert.equal((await send(actions, bidder, bid)).status, 409);
    assert.equal(batches.length, 1);
    assert.deepEqual(new Set(batches[0].map(row => row.userId)), new Set(players.map(p => p.account)));
    for (const row of batches[0]) {
      assert.equal(row.gameId, "oddbid");
      assert.equal(row.won, winners.some(p => p.account === row.userId));
      assert.equal(row.score, Number(row.won));
    }
    for (const player of players) await room.presence(player);
    const rematch = await stateOf(send(path + "/matches", host, {
      gameId: "liar", targetScore: 1, expectedRevision: final.gameRevision,
    }));
    assert.equal(rematch.game.kind, "liar");
    assert.deepEqual(rematch.previousResult, final.previousResult);
    assert.deepEqual(rematch.leaderboard, final.leaderboard);
    assert.ok(rematch.matchLeaderboard.every(row => row.score === 0));
    const vote = await lastVoteOf(room, rematch.game);
    const nextFinal = await stateOf(vote());
    assert.deepEqual(nextFinal.matchHistory.map(match => match.gameId), ["oddbid", "liar"]);
    for (const row of nextFinal.leaderboard) {
      const earlier = final.leaderboard.find(entry => entry.id === row.id).score;
      assert.equal(row.score, earlier + Number(nextFinal.finalWinnerIds.includes(row.id)));
    }
  });
}
