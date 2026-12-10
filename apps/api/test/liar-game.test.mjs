import assert from "node:assert/strict";
import { test } from "node:test";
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

// 역할을 알고 있는 테스트 참가자별로 실제 HTTP 요청을 보낸다.
const beginRound = async () => {
  const { path, host, cookies } = await gatherPlayers();
  const started = await request(path + "/start", host, {});
  assert.equal(started.status, 200);
  const { gameRevision } = await started.json();
  const selected = await request(path + "/games", host, { gameId: "liar", expectedRevision: gameRevision });
  assert.equal(selected.status, 200);
  const { game } = await selected.json();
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
    assert.deepEqual(finished.game.result, state.result);
    const next = await request(path + "/games", host, { gameId: "liar", expectedRevision: finished.gameRevision });
    assert.equal(next.status, 200);
    const nextRound = (await next.json()).game;
    assert.notEqual(nextRound.roundId, game.roundId);
    const previousResult = {
      roundId: game.roundId, liarNickname: liar.nickname, winner: state.result.winner,
      liarNumber: players.indexOf(liar) + 1, reason, word: first.word, guess: state.result.guess,
    };
    // 결과 화면을 보지 못한 세션도 다음 조회에서 직전 판의 공개 결과를 복구한다.
    const caughtUp = await (await request(path, second.cookie)).json();
    assert.equal(caughtUp.game.result, null);
    assert.deepEqual(caughtUp.previousResult, previousResult);
    const canceled = await request(`${path}/games/${nextRound.roundId}/actions`, host, { type: "cancel" });
    assert.equal(canceled.status, 200);
    assert.deepEqual((await canceled.json()).previousResult, previousResult);
  });
}
