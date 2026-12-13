import assert from "node:assert/strict";
import { test } from "node:test";
import { NunchiNumberGame } from "../dist/games/nunchi-number/nunchi-number-game.js";

const players = ["A", "B", "C", "D"].map(id => ({ id, nickname: "같은 닉네임" }));
const startTime = Date.UTC(2026, 11, 13);

/** 가상 서버 시각과 방의 참가자 세션으로 숫자를 제출한다.
 * @example const { game, pick, advanceTo } = setup(t);
 */
const setup = t => {
  let now = startTime;
  t.mock.method(Date, "now", () => now);
  const game = new NunchiNumberGame(players);
  const pick = (id, number, turnNumber = game.snapshot(id).turnNumber) => game.act(id, { type: "pick", turnNumber, number });
  const advanceTo = time => {
    now = time;
    return game.advance(time);
  };
  return { game, pick, advanceTo };
};

test("숫자는 본인에게만 보이고 재시도는 한 번으로 세며 관전·변경·잘못된 입력을 거절한다", t => {
  const { game, pick } = setup(t);
  const initial = game.snapshot("관전자");
  assert.equal(initial.endsAt, startTime + 10_000);
  assert.throws(() => pick("관전자", 2), /관전/);
  assert.throws(() => game.act("A", { type: "reveal" }), /지원하지/);
  for (const invalid of ["2", 0, 7, 1.5, NaN, null]) assert.throws(() => pick("A", invalid), /정수/);
  assert.throws(() => pick("A", 2, 2), /라운드가 바뀌/);
  pick("A", 6);
  pick("A", 6);
  assert.throws(() => pick("A", 1), /확정/);
  assert.deepEqual(game.snapshot("관전자"), { ...initial, submittedCount: 1 });
  assert.deepEqual(game.snapshot("B"), { ...initial, submittedCount: 1 });
  assert.deepEqual(game.snapshot("A"), { ...initial, submittedCount: 1, myPick: 6 });
});

test("전원 제출하면 바로 1을 공개하고 1초마다 공개 범위를 늘리며 6을 2초간 보여 준다", t => {
  const { game, pick, advanceTo } = setup(t);
  assert.equal(advanceTo(startTime + 2_000), false);
  const revealAt = Date.now();
  for (const [index, value] of [1, 1, 2, 6].entries()) pick(players[index].id, value);
  assert.equal(game.stage, "revealing");
  assert.equal(game.nextDeadline, revealAt + 1_000);
  const reveal = game.snapshot("관전자");
  assert.deepEqual(reveal.groups, [{ number: 1, playerIds: ["A", "B"] }]);
  assert.deepEqual(reveal.rounds, []);
  assert.deepEqual(reveal.standings, []);
  assert.equal(reveal.endsAt, revealAt + 7_000);
  assert.throws(() => pick("C", 2), /마감/);
  for (let seconds = 1; seconds <= 5; seconds++) {
    assert.equal(advanceTo(revealAt + seconds * 1_000 - 1), false);
    assert.equal(advanceTo(revealAt + seconds * 1_000), true);
    const step = game.snapshot("관전자");
    assert.deepEqual(step.groups.map(group => group.number), Array.from({ length: seconds + 1 }, (_, i) => i + 1));
    assert.deepEqual(step.groups[1].playerIds, ["C"]);
    assert.deepEqual(step.rounds, []);
  }
  assert.equal(advanceTo(revealAt + 6_999), false);
  assert.deepEqual(game.snapshot("관전자").groups[5].playerIds, ["D"]);
  assert.equal(advanceTo(revealAt + 7_000), true);
  assert.equal(advanceTo(revealAt + 7_000), false);
  const next = game.snapshot("A");
  assert.equal(next.stage, "choosing");
  assert.equal(next.turnNumber, 2);
  assert.equal(next.submittedCount, 0);
  assert.equal(next.myPick, null);
  assert.equal(next.rounds[0].winnerId, "C");
  assert.deepEqual(next.groups, []);
  assert.throws(() => pick("D", 6, 1), /라운드가 바뀌/);
});

test("마감에 미제출자는 기권하고 타이머가 늦어도 세 라운드와 단독 우승을 원래 시간에 한 번만 확정한다", t => {
  const { game, pick, advanceTo } = setup(t);
  advanceTo(startTime + 9_999);
  pick("D", 5);
  assert.equal(game.canCancel, true);
  assert.equal(advanceTo(startTime + 10_000), true);
  assert.throws(() => pick("C", 1), /마감/);
  advanceTo(startTime + 34_000);
  assert.equal(game.snapshot("D").turnNumber, 3);
  assert.equal(game.canCancel, true);
  advanceTo(startTime + 44_000);
  assert.equal(game.canCancel, false);
  assert.equal(game.completedRound, null);
  advanceTo(startTime + 90_000);
  assert.equal(game.stage, "result");
  assert.equal(game.nextDeadline, null);
  const outcome = game.completedRound;
  assert.equal(outcome.finishedAt, new Date(startTime + 51_000).toISOString());
  assert.deepEqual(outcome.result.rounds.map(turn => turn.winnerId), ["D", null, null]);
  assert.deepEqual(outcome.result.rounds[0].groups.flatMap(group => group.playerIds), ["D"]);
  assert.deepEqual(outcome.result.standings[0], { playerId: "D", wins: 1, awarded: true });
  assert.deepEqual([...outcome.pointsByParticipantId], [["D", 1]]);
  assert.equal(advanceTo(startTime + 95_000), false);
  assert.equal(game.completedRound, outcome);
});

test("라운드 승수가 같은 최다 승자는 모두 방 점수 1점이고 3회가 모두 중복·기권이면 전원 0점이다", t => {
  const { game, pick, advanceTo } = setup(t);
  // A 단독 승리, B 단독 승리, 전원 같은 숫자로 무승 순서로 한 판을 진행한다.
  for (const picks of [[1, 3, 2, 2], [2, 1, 3, 3], [6, 6, 6, 6]]) {
    for (const [index, value] of picks.entries()) pick(players[index].id, value);
    assert.equal(game.completedRound, null);
    advanceTo(game.snapshot("A").endsAt);
  }
  assert.deepEqual(game.completedRound.result.rounds.map(turn => turn.winnerId), ["A", "B", null]);
  assert.deepEqual([...game.completedRound.pointsByParticipantId], [["A", 1], ["B", 1]]);
  assert.deepEqual(game.completedRound.result.standings.map(row => row.awarded), [true, true, false, false]);

  const draw = new NunchiNumberGame(players);
  for (const { id } of players) draw.act(id, { type: "pick", turnNumber: 1, number: 1 });
  draw.advance(Date.now() + 100_000);
  assert.equal(draw.completedRound.result.rounds.length, 3);
  assert.ok(draw.completedRound.result.rounds.every(turn => turn.winnerId === null));
  assert.ok(draw.completedRound.result.standings.every(row => row.wins === 0 && !row.awarded));
  assert.equal(draw.completedRound.pointsByParticipantId.size, 0);
});

test("눈치 넘버 복원은 비공개 선택, 부분 공개, 이전 라운드의 승수와 원래 마감 시각을 이어간다", t => {
  let now = startTime;
  t.mock.method(Date, "now", () => now);
  let game = new NunchiNumberGame(players);
  const viewers = [...players.map(player => player.id), "관전자"];
  const restore = () => {
    const before = viewers.map(id => game.snapshot(id));
    const deadline = game.nextDeadline;
    const result = game.completedRound;
    game = NunchiNumberGame.restore(JSON.parse(JSON.stringify(game.persist())));
    assert.deepEqual(viewers.map(id => game.snapshot(id)), before);
    assert.equal(game.nextDeadline, deadline);
    assert.deepEqual(game.completedRound, result);
  };
  const pick = (id, number) => game.act(id, { type: "pick", turnNumber: game.snapshot(id).turnNumber, number });
  pick("A", 6);
  now += 4_000;
  restore();
  assert.equal(pick("A", 6), false);
  assert.throws(() => pick("A", 1), /확정/);
  assert.equal(game.snapshot("관전자").myPick, null);
  for (const [id, number] of [["B", 1], ["C", 2], ["D", 2]]) pick(id, number);
  now += 2_000;
  game.advance(now);
  restore();
  const reveal = game.snapshot("관전자");
  assert.deepEqual(reveal.groups.map(group => group.number), [1, 2, 3]);
  assert.ok(reveal.groups.every(group => !group.playerIds.includes("A")));
  now = reveal.endsAt;
  game.advance(now);
  pick("C", 3);
  restore();
  assert.equal(game.snapshot("A").rounds[0].winnerId, "B");
  now += 90_000;
  game.advance(now);
  restore();
  assert.deepEqual(game.completedRound.result.rounds.map(turn => turn.winnerId), ["B", "C", null]);
  assert.deepEqual([...game.completedRound.pointsByParticipantId], [["B", 1], ["C", 1]]);
  assert.equal(game.completedRound.finishedAt, new Date(reveal.endsAt + 34_000).toISOString());
  assert.equal(game.advance(now), false);
});

test("눈치 넘버 타이머는 알 수 없는 단계나 공개 시각으로 복원하지 않는다", () => {
  const game = new NunchiNumberGame(players);
  const state = game.persist();
  assert.throws(() => NunchiNumberGame.restore({ ...state, phase: { stage: "다른 단계", endsAt: startTime } }));
  game.advance(game.nextDeadline);
  const revealing = game.persist();
  assert.throws(() => NunchiNumberGame.restore({ ...revealing, phase: { ...revealing.phase, nextAt: null } }));
});
