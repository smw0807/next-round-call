import assert from "node:assert/strict";
import { test } from "node:test";
import { wordGroups } from "../dist/games/liar/word-groups.js";
import { createRoom, request, startGuest } from "./room-client.mjs";

// 독립 세션 세 개로 같은 방에 입장한다.
const gatherPlayers = async () => {
  const host = await startGuest();
  const room = await createRoom(host);
  const path = `/rooms/${room.roomId}`;
  const cookies = new Map([[room.viewerId, host]]);
  // 모두 같은 닉네임이어도 차례, 투표, 지난 판의 라이어를 서로 구분할 수 있어야 한다.
  for (let i = 0; i < 2; i++) {
    const cookie = await startGuest();
    const joined = await request(path + "/join", cookie, { nickname: "방장" });
    assert.equal(joined.status, 200);
    cookies.set((await joined.json()).viewerId, cookie);
  }
  return { path, host, cookies };
};

// 이미 열린 판에서 각 세션이 확인한 역할과 행동 요청을 준비한다.
const readRound = async ({ path, host, cookies }, game) => {
  const players = [];
  for (const player of game.players) {
    const cookie = cookies.get(player.id);
    const response = await request(path, cookie);
    assert.equal(response.status, 200);
    const snapshot = await response.json();
    players.push({ ...player, cookie, role: snapshot.game.role, word: snapshot.game.word });
  }
  const act = (cookie, body) => request(`${path}/games/${game.roundId}/actions`, cookie, body);
  return { path, host, game, players, act };
};

// 진행 중인 경기에서 방장이 같은 게임의 다음 판을 연다.
const selectRound = async (room, gameRevision) => {
  const selected = await request(room.path + "/games", room.host, { gameId: "liar", expectedRevision: gameRevision });
  assert.equal(selected.status, 200);
  return readRound(room, (await selected.json()).game);
};

// 새 방에서 첫 판을 시작한다.
const beginRound = async () => {
  const room = await gatherPlayers();
  const started = await request(room.path + "/start", room.host, {});
  assert.equal(started.status, 200);
  return selectRound(room, (await started.json()).gameRevision);
};

test("미니게임 선택에는 게임 시작, 방장 권한, 접속 중인 서로 다른 세 명이 필요하다", async () => {
  const { path, host, cookies } = await gatherPlayers();
  const [guest, third] = [...cookies.values()].slice(1);
  const select = (cookie, revision, gameId = "liar") =>
    request(path + "/games", cookie, { gameId, expectedRevision: revision });
  assert.equal((await select(host, 0)).status, 409);
  const started = await (await request(path + "/start", host, {})).json();
  const revision = started.gameRevision;
  assert.equal((await select(undefined, revision)).status, 403);
  assert.equal((await select(guest, revision)).status, 403);
  assert.equal((await select(host, revision, "unknown")).status, 400);

  const connection = { connectionId: "a".repeat(32) };
  await request(path + "/presence", third, connection);
  await request(path + "/leave", third, connection);
  await request(path + "/presence", host, { connectionId: "b".repeat(32) });
  await request(path + "/presence", host, { connectionId: "c".repeat(32) });
  assert.equal((await select(host, revision)).status, 409);
  await request(path + "/presence", third, { connectionId: "d".repeat(32) });

  const simultaneous = await Promise.all([select(host, revision), select(host, revision)]);
  assert.deepEqual(simultaneous.map(r => r.status).sort(), [200, 409]);
  const active = await (await request(path, host)).json();
  assert.equal(active.game.players.length, 3);
  const actions = `${path}/games/${active.game.roundId}/actions`;
  assert.equal((await request(actions, guest, { type: "cancel" })).status, 403);
  assert.equal((await select(host, active.gameRevision)).status, 409);
  const canceled = await (await request(actions, host, { type: "cancel" })).json();
  assert.equal(canceled.game, null);
  assert.ok(canceled.gameRevision > active.gameRevision);
  assert.equal((await select(host, revision)).status, 409);
  const next = await (await select(host, canceled.gameRevision)).json();
  assert.notEqual(next.game.roundId, active.game.roundId);
  assert.equal((await request(actions, host, { type: "cancel" })).status, 409);
  assert.deepEqual((await (await request(path, host)).json()).game, next.game);
});

test("라이어·관전자에게 제시어가 노출되지 않고 접속을 복구해도 배정과 차례가 유지된다", async () => {
  const { path, game, players, act } = await beginRound();
  const citizens = players.filter(p => p.role === "civilian");
  const liars = players.filter(p => p.role === "liar");
  assert.equal(citizens.length, 2);
  assert.equal(liars.length, 1);
  const word = citizens[0].word;
  assert.ok(word?.length > 0);
  assert.equal(citizens[1].word, word);
  assert.equal(liars[0].word, null);
  const liarView = await (await request(path, liars[0].cookie)).json();
  assert.equal(liarView.previousResult, null);
  assert.equal(JSON.stringify(liarView).includes(word), false);
  assert.equal(liarView.game.result, null);
  for (const player of liarView.game.players) assert.deepEqual(Object.keys(player).sort(), ["id", "nickname"]);

  const late = await startGuest();
  const spectator = await (await request(path + "/join", late, { nickname: "관전자" })).json();
  assert.equal(spectator.game.role, "spectator");
  assert.equal(spectator.game.word, null);
  assert.equal(JSON.stringify(spectator).includes(word), false);
  assert.equal(spectator.game.players.length, 3);
  assert.equal((await act(late, { type: "clue", text: "힌트" })).status, 403);
  assert.equal((await act(undefined, { type: "clue", text: "힌트" })).status, 403);

  const current = players.find(p => p.id === game.turnId);
  const other = players.find(p => p.id !== game.turnId);
  assert.ok(!(await act(other.cookie, { type: "clue", text: "새치기" })).ok);
  for (const text of [" ", "가".repeat(81)]) {
    assert.equal((await act(current.cookie, { type: "clue", text })).status, 400);
  }
  const submit = () => act(current.cookie, { type: "clue", text: "첫 힌트" });
  await Promise.all([submit(), submit()]);
  const restored = await (await request(path + "/presence", current.cookie, { connectionId: "e".repeat(32) })).json();
  assert.equal(restored.viewerId, current.id);
  assert.equal(restored.game.role, current.role);
  assert.equal(restored.game.word, current.word);
  assert.notEqual(restored.game.turnId, current.id);
  assert.deepEqual(restored.game.clues, [{ playerId: current.id, text: "첫 힌트" }]);
});

for (const reason of ["correctGuess", "wrongGuess", "tie", "wrongSuspect"]) {
  test(`한 판의 힌트·비밀 투표·최종 승패를 처리한다 (${reason})`, async () => {
    const { host, path, game, players, act } = await beginRound();
    const liar = players.find(p => p.role === "liar");
    const citizens = players.filter(p => p.role === "civilian");
    const [first, second] = citizens;
    let state = game;
    for (let i = 0; i < players.length; i++) {
      const player = players.find(p => p.id === state.turnId);
      assert.equal(state.stage, "clues");
      const response = await act(player.cookie, { type: "clue", text: `설명 ${i + 1}` });
      assert.equal(response.status, 200);
      state = (await response.json()).game;
    }
    assert.equal(state.stage, "vote");
    assert.equal(state.result, null);
    assert.ok(!(await act(first.cookie, { type: "vote", targetId: first.id })).ok);
    assert.ok(!(await act(first.cookie, { type: "vote", targetId: "missing" })).ok);
    const targets = reason === "tie" ? [first, second, liar] :
      reason === "wrongSuspect" ? [first, liar, first] : [first, liar, liar];
    const voters = [liar, first, second];
    for (const [i, voter] of voters.entries()) {
      const vote = { type: "vote", targetId: targets[i].id };
      const response = await act(voter.cookie, vote);
      assert.equal(response.status, 200);
      state = (await response.json()).game;
      if (i === voters.length - 1) {
        assert.equal((await act(voter.cookie, vote)).status, 409);
      }
      if (i === 0) {
        assert.equal(state.myVote, vote.targetId);
        await act(voter.cookie, { type: "vote", targetId: second.id });
        const other = (await (await request(path, first.cookie)).json()).game;
        assert.equal(other.votesCast, 1);
        assert.equal(other.myVote, null);
        assert.equal(other.result, null);
        assert.equal((await (await request(path, liar.cookie)).json()).game.myVote, vote.targetId);
      }
    }
    if (reason === "correctGuess" || reason === "wrongGuess") {
      assert.equal(state.stage, "guess");
      const beforeGuess = await (await request(path, host)).json();
      assert.ok(beforeGuess.leaderboard.every(entry => entry.score === 0));
      const action = { type: "guess", text: reason === "correctGuess" ? first.word : "목록에없는정답" };
      assert.equal((await act(first.cookie, action)).status, 403);
      const response = await act(liar.cookie, action);
      assert.equal(response.status, 200);
      state = (await response.json()).game;
    }
    assert.equal(state.stage, "result");
    assert.equal(state.result.reason, reason);
    assert.equal(state.result.winner, reason === "wrongGuess" ? "citizens" : "liar");
    assert.equal(state.result.word, first.word);
    assert.equal(state.result.liarId, liar.id);
    await act(liar.cookie, { type: "guess", text: "결과 변경 시도" });
    const finished = await (await request(path, host)).json();
    assert.equal(finished.phase, "playing");
    assert.deepEqual(finished.finalWinnerIds, []);
    assert.deepEqual(finished.game.result, state.result);
    const winners = reason === "wrongGuess" ? citizens : [liar];
    const losers = reason === "wrongGuess" ? [liar] : citizens;
    const expectedBoard = [...winners, ...losers].map(player => {
      const won = winners.includes(player);
      return {
        id: player.id, nickname: player.nickname, memberNumber: players.indexOf(player) + 1,
        score: won ? 1 : 0, rank: won ? 1 : winners.length + 1,
      };
    });
    assert.deepEqual(finished.leaderboard, expectedBoard);
    const next = await request(path + "/games", host, { gameId: "liar", expectedRevision: finished.gameRevision });
    assert.equal(next.status, 200);
    const nextRound = (await next.json()).game;
    assert.notEqual(nextRound.roundId, game.roundId);
    const previousResult = {
      roundId: game.roundId, liarId: liar.id, liarNickname: liar.nickname, winner: state.result.winner,
      liarNumber: players.indexOf(liar) + 1, reason, word: first.word, guess: state.result.guess,
    };
    // 결과 화면을 보지 못한 세션도 다음 조회에서 직전 판의 공개 결과를 복구한다.
    const caughtUp = await (await request(path, second.cookie)).json();
    assert.deepEqual(caughtUp.leaderboard, expectedBoard);
    assert.equal(caughtUp.game.result, null);
    assert.deepEqual(caughtUp.previousResult, previousResult);
    const canceled = await request(`${path}/games/${nextRound.roundId}/actions`, host, { type: "cancel" });
    assert.equal(canceled.status, 200);
    const afterCancel = await canceled.json();
    assert.deepEqual(afterCancel.previousResult, previousResult);
    assert.deepEqual(afterCancel.leaderboard, expectedBoard);
  });
}

test("두 판의 승점을 방별로 한 번씩 쌓고 재접속자와 관전자의 순위를 구분한다", async () => {
  const room = await gatherPlayers();
  const { path, host } = room;
  const late = await startGuest();
  const outside = await request(path, late);
  assert.equal(outside.status, 403);
  assert.equal("leaderboard" in (await outside.json()), false);

  const beforeStart = await (await request(path, host)).json();
  const saved = await request(path + "/target-score", host, { targetScore: 2, expectedRevision: beforeStart.gameRevision });
  assert.equal(saved.status, 200);
  let current = await (await request(path + "/start", host, {})).json();
  assert.deepEqual(current.leaderboard.map(row => [row.memberNumber, row.rank, row.score]),
    [[1, 1, 0], [2, 1, 0], [3, 1, 0]]);
  const scores = new Map(current.leaderboard.map(row => [row.id, 0]));
  for (let round = 0; round < 2; round++) {
    const { players, act } = await selectRound(room, current.gameRevision);
    assert.equal(players.length, 3);
    const liar = players.find(p => p.role === "liar");
    const citizens = players.filter(p => p.role === "civilian");
    const away = citizens[0];
    if (round === 0) {
      const spectator = await (await request(path + "/join", late, { nickname: "관전", score: 100 })).json();
      assert.equal(spectator.game.role, "spectator");
      scores.set(spectator.viewerId, 0);
      // 관전자가 방을 닫아도 순위에는 남고 다음 판의 플레이어에는 포함되지 않는다.
      assert.equal((await request(path + "/leave", late, { connectionId: "f".repeat(32) })).status, 204);
    }
    for (const player of players) {
      assert.equal((await act(player.cookie, { type: "clue", text: "힌트" })).status, 200);
    }
    for (const player of players) {
      const targetId = player.id === liar.id ? away.id : liar.id;
      assert.equal((await act(player.cookie, { type: "vote", targetId })).status, 200);
    }
    // 투표를 마친 시민 한 명이 나간 상태에서 시민 승리가 확정된다.
    const tab = { connectionId: String(round + 1).repeat(32) };
    assert.equal((await request(path + "/presence", away.cookie, tab)).status, 200);
    assert.equal((await request(path + "/leave", away.cookie, tab)).status, 204);
    const lastGuess = { type: "guess", text: "오답", score: 100, winner: "liar" };
    const attempts = await Promise.all([act(liar.cookie, lastGuess), act(liar.cookie, lastGuess)]);
    assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409]);
    const settled = await attempts.find(response => response.ok).json();
    assert.equal(settled.game.result.winner, "citizens");
    assert.ok(settled.participants.every(player => player.id !== away.id));
    for (const citizen of citizens) scores.set(citizen.id, scores.get(citizen.id) + 1);
    assert.equal(settled.leaderboard.length, scores.size);
    for (const row of settled.leaderboard) {
      assert.equal(row.score, scores.get(row.id));
      assert.equal(row.rank, 1 + [...scores.values()].filter(score => score > row.score).length);
    }
    const goalReached = [...scores].filter(([, score]) => score >= 2).map(([id]) => id);
    assert.equal(settled.phase, round === 0 ? "playing" : "finished");
    assert.deepEqual(settled.finalWinnerIds, goalReached);
    current = await (await request(path + "/join", away.cookie, { nickname: "재접속" })).json();
    assert.equal(current.viewerId, away.id);
    assert.deepEqual(current.leaderboard, settled.leaderboard);
    assert.deepEqual(current.finalWinnerIds, settled.finalWinnerIds);
  }
  assert.equal(current.leaderboard[0].score, 2);
  const topPlayer = room.cookies.get(current.leaderboard[0].id);
  const otherRoom = await createRoom(topPlayer);
  assert.deepEqual(otherRoom.leaderboard, [
    { id: otherRoom.viewerId, nickname: "방장", memberNumber: 1, score: 0, rank: 1 },
  ]);
});

// 실제 힌트·투표·추측으로 지정한 참가자의 팀이 이기게 한다.
const finishFor = async ({ players, act }, winnerId) => {
  const liar = players.find(player => player.role === "liar");
  for (const player of players) {
    assert.equal((await act(player.cookie, { type: "clue", text: "한 줄 힌트" })).status, 200);
  }
  let last;
  for (const [index, player] of players.entries()) {
    const next = players[(index + 1) % players.length];
    const target = liar.id === winnerId || player === liar ? next : liar;
    last = await act(player.cookie, { type: "vote", targetId: target.id });
    assert.equal(last.status, 200);
  }
  if (liar.id !== winnerId) {
    last = await act(liar.cookie, { type: "guess", text: "오답입니다" });
    assert.equal(last.status, 200);
  }
  return last.json();
};

test("방장이 교체되어도 현재 판과 최종 순위가 유지되고 새 방장이 판 중단과 재경기를 진행한다", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const room = await gatherPlayers();
  const { host, path, cookies } = room;
  const [successorId, successor] = [...cookies][1];
  assert.equal((await request(path + "/target-score", host, { targetScore: 1, expectedRevision: 0 })).status, 200);
  const started = await (await request(path + "/start", host, {})).json();
  const round = await selectRound(room, started.gameRevision);
  const [firstPlayer] = round.players;
  assert.equal((await round.act(firstPlayer.cookie, { type: "clue", text: "첫 번째 힌트" })).status, 200);
  const before = await (await request(path, successor)).json();

  const tab = { connectionId: "a".repeat(32) };
  const newTab = { connectionId: "b".repeat(32) };
  assert.equal((await request(path + "/presence", host, tab)).status, 200);
  assert.equal((await request(path + "/leave", host, tab)).status, 204);
  now += 5_000;
  const transferred = await (await request(path, successor)).json();
  assert.deepEqual(transferred.game, before.game);
  assert.deepEqual(transferred.participants.filter(p => p.isHost).map(p => p.id), [successorId]);
  assert.equal((await request(path + "/presence", host, newTab)).status, 200);
  assert.equal((await round.act(host, { type: "cancel" })).status, 403);
  const canceled = await (await round.act(successor, { type: "cancel" })).json();
  assert.equal(canceled.game, null);
  const selection = { gameId: "liar", expectedRevision: canceled.gameRevision };
  assert.equal((await request(path + "/games", host, selection)).status, 403);
  const restarted = await (await request(path + "/games", successor, selection)).json();
  const finished = await finishFor(await readRound(room, restarted.game), successorId);
  assert.equal(finished.phase, "finished");

  // 결과 화면에서 후임 방장까지 나가면 남은 사람도 확정된 점수를 이어서 재경기할 수 있다.
  assert.equal((await request(path + "/presence", successor, tab)).status, 200);
  assert.equal((await request(path + "/leave", successor, tab)).status, 204);
  now += 5_000;
  const returned = await (await request(path + "/presence", successor, newTab)).json();
  assert.deepEqual(returned.participants.filter(p => p.isHost).map(p => p.id), [started.viewerId]);
  assert.deepEqual(returned.leaderboard, finished.leaderboard);
  assert.deepEqual(returned.finalWinnerIds, finished.finalWinnerIds);
  assert.deepEqual(returned.matchHistory, finished.matchHistory);
  const rematch = { gameId: "liar", targetScore: 2, expectedRevision: returned.gameRevision };
  assert.equal((await request(path + "/matches", successor, rematch)).status, 403);
  const next = await (await request(path + "/matches", host, rematch)).json();
  assert.equal(next.matchNumber, 2);
  assert.deepEqual(next.leaderboard, finished.leaderboard);
});

const catalog = wordGroups.flatMap(({ category, words }) => words.map(word => ({ category, word })));
const categoryByWord = new Map(catalog.map(({ category, word }) => [word, category]));

test("제시어 목록은 120개 이상이며 게임에서 같은 정답으로 취급하는 단어가 겹치지 않는다", () => {
  assert.ok(catalog.length >= 120);
  const answers = catalog.map(({ word }) => word.normalize("NFC").replace(/\s/gu, ""));
  assert.equal(new Set(answers).size, catalog.length);
});

// 시민에게 보인 제시어가 실제 목록에 있으며 올바른 카테고리에 속하는지 확인한다.
const civilianWord = ({ players, game }) => {
  const { word } = players.find(player => player.role === "civilian");
  assert.equal(categoryByWord.get(word), game.category);
  return word;
};

// 이미 제시어를 본 판을 중단하고 다음 판을 연다.
const cancelAndStartNext = async (room, round) => {
  const canceled = await round.act(room.host, { type: "cancel" });
  assert.equal(canceled.status, 200);
  return selectRound(room, (await canceled.json()).gameRevision);
};

test("방마다 제시어를 독립적으로 소진하고 중단·재경기를 거쳐도 전체 목록을 한 번씩 사용한다", async t => {
  // 수백 판을 진행하는 동안에도 두 방의 참가자가 계속 접속 중인 상황을 유지한다.
  const joinedAt = Date.now();
  t.mock.method(Date, "now", () => joinedAt);
  const room = await gatherPlayers();
  const target = await request(room.path + "/target-score", room.host, { targetScore: 1, expectedRevision: 0 });
  assert.equal(target.status, 200);
  const started = await (await request(room.path + "/start", room.host, {})).json();
  let round = await selectRound(room, started.gameRevision);
  const unused = new Set(categoryByWord.keys());
  assert.ok(unused.delete(civilianWord(round)));
  while (unused.size > 1) {
    round = await cancelAndStartNext(room, round);
    assert.ok(unused.delete(civilianWord(round)), "중단 후 같은 주기 안에 단어가 다시 나왔습니다.");
  }
  const [lastWord] = unused;
  const finished = await finishFor(round, round.players[0].id);
  assert.equal(finished.phase, "finished");

  // 다른 방에서 마지막 후보를 실제로 뽑은 직후 첫 방도 그 단어를 뽑을 수 있어야 한다.
  const other = await gatherPlayers();
  const otherStarted = await (await request(other.path + "/start", other.host, {})).json();
  let otherRound = await selectRound(other, otherStarted.gameRevision);
  const otherSeen = new Set();
  while (civilianWord(otherRound) !== lastWord) {
    const word = civilianWord(otherRound);
    assert.ok(!otherSeen.has(word), "새 방이 전체 제시어를 사용하기 전에 단어가 겹쳤습니다.");
    otherSeen.add(word);
    otherRound = await cancelAndStartNext(other, otherRound);
  }

  const restart = revision => request(room.path + "/matches", room.host, {
    gameId: "liar", targetScore: 1, expectedRevision: revision,
  });
  assert.equal((await restart(finished.gameRevision - 1)).status, 409);
  const rematch = await restart(finished.gameRevision);
  assert.equal(rematch.status, 200);
  round = await readRound(room, (await rematch.json()).game);
  assert.equal(civilianWord(round), lastWord, "새 경기나 거절된 시작 요청이 마지막 후보를 바꿨습니다.");

  const secondCycle = new Set();
  for (let i = 0; i < catalog.length; i++) {
    round = await cancelAndStartNext(room, round);
    const word = civilianWord(round);
    if (i === 0) assert.notEqual(word, lastWord, "새 주기의 첫 제시어가 직전 판과 겹쳤습니다.");
    secondCycle.add(word);
  }
  assert.deepEqual(secondCycle, new Set(categoryByWord.keys()));
});

test("종료한 경기만 방장이 재시작하고 경기별 우승 기록과 방 종합 점수를 이어간다", async () => {
  const room = await gatherPlayers();
  const { host, path } = room;
  const guest = [...room.cookies.values()][1];
  const outsider = await startGuest();
  const read = async (cookie) => (await request(path, cookie)).json();
  const restart = (cookie, revision, changes = {}) => request(path + "/matches", cookie, {
    gameId: "liar", targetScore: 2, expectedRevision: revision, ...changes,
  });
  const initial = await read(host);
  assert.equal(initial.matchNumber, 1);
  assert.deepEqual(initial.matchHistory, []);
  assert.equal((await restart(host, initial.gameRevision)).status, 409);
  assert.equal((await request(path + "/target-score", host, { targetScore: 1, expectedRevision: initial.gameRevision })).status, 200);
  const started = await (await request(path + "/start", host, {})).json();
  const firstRound = await selectRound(room, started.gameRevision);
  const liar = firstRound.players.find(player => player.role === "liar");
  await finishFor(firstRound, liar.id);
  const final = await read(host);
  const firstRecord = {
    matchNumber: 1, gameId: "liar", targetScore: 1, winnerIds: [liar.id], leaderboard: final.matchLeaderboard,
  };
  assert.equal(final.phase, "finished");
  assert.deepEqual(final.leaderboard, final.matchLeaderboard);
  assert.deepEqual(final.matchHistory, [firstRecord]);

  const revision = final.gameRevision;
  for (const cookie of [undefined, outsider, guest]) {
    const denied = await restart(cookie, revision);
    assert.equal(denied.status, 403);
    assert.ok(!("matchHistory" in (await denied.json())));
  }
  for (const changes of [{ gameId: "unknown" }, { targetScore: 0 }, { targetScore: 1.5 }, { targetScore: "2" }]) {
    assert.equal((await restart(host, revision, changes)).status, 400);
  }
  assert.equal((await restart(host, revision - 1)).status, 409);
  const away = { connectionId: "7".repeat(32) };
  assert.equal((await request(path + "/leave", guest, away)).status, 204);
  assert.equal((await restart(host, revision)).status, 409);
  assert.equal((await request(path + "/join", guest, { nickname: "복귀" })).status, 200);
  assert.deepEqual(await read(host), final);

  // 첫 경기 뒤 합류한 친구는 두 번째 경기부터 득점한다.
  const joined = await (await request(path + "/join", outsider, { nickname: "새 참가자" })).json();
  room.cookies.set(joined.viewerId, outsider);
  assert.deepEqual(joined.matchHistory, [firstRecord]);
  const duplicate = await Promise.all([restart(host, revision), restart(host, revision)]);
  assert.deepEqual(duplicate.map(response => response.status).sort(), [200, 409]);
  const next = await duplicate.find(response => response.ok).json();
  assert.equal(next.roomId, initial.roomId);
  assert.equal(next.phase, "playing");
  assert.equal(next.matchNumber, 2);
  assert.equal(next.matchGameId, "liar");
  assert.equal(next.targetScore, 2);
  assert.ok(next.gameRevision > revision);
  assert.notEqual(next.game.roundId, firstRound.game.roundId);
  assert.deepEqual(next.finalWinnerIds, []);
  // 폴링 한 번 사이에 재시작해도 모든 세션이 직전 판의 공개 결과를 볼 수 있다.
  assert.deepEqual(next.previousResult, final.previousResult);
  assert.deepEqual((await read(guest)).previousResult, final.previousResult);
  assert.ok(next.matchLeaderboard.every(entry => entry.score === 0));
  assert.deepEqual(next.leaderboard, joined.leaderboard);
  assert.equal((await firstRound.act(host, { type: "cancel" })).status, 409);
  assert.equal((await restart(host, next.gameRevision)).status, 409);

  const mid = await finishFor(await readRound(room, next.game), joined.viewerId);
  assert.equal(mid.phase, "playing");
  assert.equal(mid.previousResult.roundId, next.game.roundId);
  assert.deepEqual(mid.matchHistory, [firstRecord]);
  const lastRound = await selectRound(room, mid.gameRevision);
  const end = await finishFor(lastRound, joined.viewerId);
  assert.equal(end.phase, "finished");
  assert.ok(end.finalWinnerIds.includes(joined.viewerId));
  assert.deepEqual(end.matchHistory, [firstRecord, {
    matchNumber: 2, gameId: "liar", targetScore: 2, winnerIds: end.finalWinnerIds, leaderboard: end.matchLeaderboard,
  }]);
  for (const { id, score, rank } of end.leaderboard) {
    const current = end.matchLeaderboard.find(entry => entry.id === id);
    assert.equal(score, current.score + (id === liar.id ? 1 : 0));
    assert.equal(rank, 1 + end.leaderboard.filter(entry => entry.score > score).length);
  }
  const formerWinner = await read(room.cookies.get(liar.id));
  assert.deepEqual(formerWinner.leaderboard, end.leaderboard);
  assert.deepEqual(formerWinner.matchHistory, end.matchHistory);
  assert.equal((await restart(host, revision)).status, 409);
});

for (const side of ["liar", "citizens"]) {
  test(`목표 1점에 도달하면 최종 승자를 확정하고 방을 종료한다 (${side})`, async () => {
    const room = await gatherPlayers();
    const { path, host } = room;
    const initial = await (await request(path, host)).json();
    const saved = await request(path + "/target-score", host, { expectedRevision: initial.gameRevision, targetScore: 1 });
    assert.equal(saved.status, 200);
    const started = await (await request(path + "/start", host, {})).json();
    const { players, game, act } = await selectRound(room, started.gameRevision);
    const liar = players.find(player => player.role === "liar");
    const citizens = players.filter(player => player.role === "civilian");
    const away = citizens.find(player => player.cookie !== host);
    for (const player of players) {
      assert.equal((await act(player.cookie, { type: "clue", text: "한 줄 설명" })).status, 200);
    }
    for (const [i, player] of players.entries()) {
      // 동률 투표는 바로 종료되고 라이어 단독 지목은 마지막 추측을 기다린다.
      const suspect = side === "liar" ? players[(i + 1) % players.length] : player === liar ? citizens[0] : liar;
      assert.equal((await act(player.cookie, { type: "vote", targetId: suspect.id })).status, 200);
    }
    if (side === "citizens") {
      const guessing = await (await request(path, host)).json();
      assert.equal(guessing.phase, "playing");
      assert.deepEqual(guessing.finalWinnerIds, []);
      const leavingCitizen = away.cookie;
      const tab = { connectionId: "e".repeat(32) };
      assert.equal((await request(path + "/presence", leavingCitizen, tab)).status, 200);
      assert.equal((await request(path + "/leave", leavingCitizen, tab)).status, 204);
      const guess = { type: "guess", text: "오답", finalWinnerIds: [liar.id] };
      const duplicates = await Promise.all([act(liar.cookie, guess), act(liar.cookie, guess)]);
      assert.deepEqual(duplicates.map(response => response.status).sort(), [200, 409]);
    }
    const final = await (await request(path, host)).json();
    assert.equal(final.targetScore, 1);
    assert.equal(final.phase, "finished");
    assert.equal(final.game.stage, "result");
    assert.equal(final.game.result.winner, side);
    assert.equal(final.previousResult.roundId, game.roundId);
    const winningIds = (side === "liar" ? [liar] : citizens).map(player => player.id);
    assert.deepEqual(final.finalWinnerIds, winningIds);
    if (side === "citizens") assert.ok(final.participants.every(entry => entry.id !== away.id));
    for (const row of final.leaderboard) assert.equal(row.score, winningIds.includes(row.id) ? 1 : 0);

    const version = { expectedRevision: final.gameRevision };
    assert.equal((await request(path + "/games", host, { gameId: "liar", ...version })).status, 409);
    assert.equal((await request(path + "/target-score", host, { targetScore: 10, ...version })).status, 409);
    assert.equal((await act(host, { type: "cancel" })).status, 409);
    const retry = await request(path + "/start", host, {});
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), final);

    const late = await startGuest();
    const denied = await request(path, late);
    assert.equal(denied.status, 403);
    assert.ok(!("finalWinnerIds" in (await denied.json())));
    const joined = await (await request(path + "/join", late, { nickname: "관전" })).json();
    assert.equal(joined.phase, "finished");
    assert.deepEqual(joined.finalWinnerIds, winningIds);
    assert.equal(joined.leaderboard.find(row => row.id === joined.viewerId).score, 0);
  });
}
