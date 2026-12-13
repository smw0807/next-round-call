import assert from "node:assert/strict";
import { test } from "node:test";
import { OneMoreCardGame } from "../dist/games/one-more-card/one-more-card-game.js";

const players = ["A", "B", "C"].map(id => ({ id, nickname: "같은 닉네임" }));
const gems = amount => ({ type: "gems", amount });
const trap = kind => ({ type: "trap", trap: kind });

/** 현재 공개 카드를 보고 해당 참가자의 선택을 보낸다. @example choose(game, "A", "continue"); */
const choose = (game, playerId, choice) => {
  const { expeditionNumber, cards } = game.snapshot(playerId);
  return game.act(playerId, { type: "choose", choice, expeditionNumber, cardNumber: cards.length });
};

test("전원이 확정하기 전에는 본인 선택과 제출 수만 보이고, 같은 카드 재시도는 한 번만 적용된다", () => {
  const game = new OneMoreCardGame(players, () => [gems(10), gems(8), trap("fire"), trap("fire")]);
  const before = game.snapshot("관전자");
  // 관전 응답 전체를 확인해 다음 카드나 비공개 선택 목록이 별도 필드로 노출되는 회귀도 잡는다.
  assert.deepEqual(before, {
    kind: "one-more-card", roundId: game.roundId, stage: "choosing", players,
    expeditionNumber: 1, cards: [gems(10)],
    explorers: players.map(({ id }) => ({ playerId: id, banked: 0, carrying: 3, exploring: true })),
    submittedCount: 0, myChoice: null, expeditions: [], standings: [],
  });
  assert.throws(() => choose(game, "관전자", "continue"), /관전/);
  assert.throws(() => choose(game, "A", "cancel"), /선택/);
  const first = { type: "choose", choice: "leave", expeditionNumber: 1, cardNumber: 1 };
  for (const invalid of [null, "1", 1.5, 0]) {
    assert.throws(() => game.act("A", { ...first, cardNumber: invalid }), /번호/);
    assert.throws(() => game.act("A", { ...first, expeditionNumber: invalid }), /번호/);
  }
  assert.equal(game.act("A", first), true);
  assert.equal(game.act("A", first), false);
  assert.throws(() => choose(game, "A", "continue"), /확정/);
  assert.deepEqual(game.snapshot("관전자"), { ...before, submittedCount: 1 });
  assert.deepEqual(game.snapshot("B"), { ...before, submittedCount: 1 });
  assert.deepEqual(game.snapshot("A"), { ...before, submittedCount: 1, myChoice: "leave" });

  choose(game, "B", "continue");
  choose(game, "C", "continue");
  const next = game.snapshot("A");
  assert.equal(next.submittedCount, 0);
  assert.equal(next.myChoice, null);
  assert.deepEqual(next.cards, [gems(10), gems(8)]);
  assert.deepEqual(next.explorers, [
    { playerId: "A", banked: 3, carrying: 0, exploring: false },
    { playerId: "B", banked: 0, carrying: 7, exploring: true },
    { playerId: "C", banked: 0, carrying: 7, exploring: true },
  ]);
  assert.throws(() => choose(game, "A", "continue"), /챙겨 나왔/);
  assert.throws(() => game.act("B", first), /바뀌/);
  choose(game, "B", "leave");
  choose(game, "C", "leave");
  assert.throws(() => game.act("A", first), /바뀌/);
  const second = game.snapshot("A");
  assert.equal(second.expeditionNumber, 2);
  assert.deepEqual(second.cards, [gems(10)]);
  assert.deepEqual(second.expeditions[0], {
    number: 1, endReason: "returned", cards: [gems(10), gems(8)],
    gains: [{ playerId: "A", gems: 3 }, { playerId: "B", gems: 7 }, { playerId: "C", gems: 7 }],
  });
  assert.ok(second.explorers.every(row => row.exploring && row.carrying === 3));
});

test("귀환 직후 같은 함정이 나와도 확보한 보석은 남고, 세 탐험 합계의 단독 우승만 방 점수로 준다", () => {
  const decks = [
    [gems(18), gems(9), trap("rock"), trap("snake"), trap("rock")],
    [gems(12), trap("rock"), trap("rock")],
    [gems(9)],
  ];
  const game = new OneMoreCardGame(players, () => decks.shift());
  choose(game, "A", "leave");
  choose(game, "B", "continue");
  choose(game, "C", "continue");
  for (let turn = 0; turn < 2; turn++) {
    choose(game, "B", "continue");
    choose(game, "C", "continue");
  }
  assert.equal(game.snapshot("B").cards.length, 4);
  choose(game, "B", "leave");
  choose(game, "C", "continue");
  let state = game.snapshot("C");
  assert.equal(state.expeditionNumber, 2);
  assert.equal(state.expeditions[0].endReason, "trap");
  assert.deepEqual(state.expeditions[0].cards.at(-1), trap("rock"));
  assert.deepEqual(state.expeditions[0].gains.map(row => row.gems), [6, 10, 0]);
  for (const player of players) choose(game, player.id, "continue");
  assert.equal(game.snapshot("A").expeditionNumber, 2);
  for (const player of players) choose(game, player.id, "continue");
  assert.equal(game.completedRound, null);
  state = game.snapshot("B");
  assert.equal(state.expeditionNumber, 3);
  assert.deepEqual(state.expeditions[1].gains.map(row => row.gems), [0, 0, 0]);
  assert.deepEqual(state.explorers.map(row => row.banked), [6, 10, 0]);
  for (const player of players) choose(game, player.id, "leave");
  const completed = game.completedRound;
  assert.deepEqual(completed.result.standings, [
    { playerId: "B", gems: 13, awarded: true }, { playerId: "A", gems: 9, awarded: false },
    { playerId: "C", gems: 3, awarded: false },
  ]);
  assert.deepEqual([...completed.pointsByParticipantId], [["B", 1]]);
  assert.equal(completed.result.expeditions.length, 3);
  assert.throws(() => choose(game, "A", "continue"), /끝난 판/);
  assert.equal(game.completedRound, completed);
});

test("모두 돌아오거나 끝까지 함정에 걸리면 최다 보석 동점자 모두가 1점이다", () => {
  for (const choice of ["leave", "continue"]) {
    const game = new OneMoreCardGame(players);
    for (let turns = 0; game.stage === "choosing"; turns++) {
      // 13장 덱에는 각 종류의 함정이 두 장씩 있어 계속 선택해도 세 탐험이 유한하게 끝난다.
      assert.ok(turns < 3 * 13);
      const state = game.snapshot("A");
      assert.equal(state.cards[0].type, "gems");
      assert.ok(state.cards[0].amount >= 8);
      for (const player of players) choose(game, player.id, choice);
    }
    const result = game.completedRound.result;
    assert.ok(result.expeditions.every(row => row.endReason === (choice === "leave" ? "returned" : "trap")));
    assert.ok(result.standings.every(row => row.awarded && row.gems === result.standings[0].gems));
    assert.equal(result.standings[0].gems === 0, choice === "continue");
    assert.deepEqual([...game.completedRound.pointsByParticipantId], [["A", 1], ["B", 1], ["C", 1]]);
    assert.ok(game.snapshot("A").explorers.every(row => !row.exploring && row.carrying === 0));
  }
});
