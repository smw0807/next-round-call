import assert from "node:assert/strict";
import { test } from "node:test";
import { Baskin31Game } from "../dist/games/baskin-31/baskin-31-game.js";
import { LiarGame } from "../dist/games/liar/liar-game.js";
import { OneMoreCardGame } from "../dist/games/one-more-card/one-more-card-game.js";

const players = ["A", "B", "C"].map(id => ({ id, nickname: "동명이인" }));

/**
 * 저장 문서를 JSON으로 왕복하고 참가자·관전자의 응답과 정산 정보를 비교한다.
 * @example const resumed = restore(game);
 */
const restore = game => {
  const stored = JSON.parse(JSON.stringify(game.persist()));
  const restored = game.constructor.restore(stored);
  assert.deepEqual(restored.persist(), stored);
  for (const id of ["A", "B", "C", "관전자"]) {
    assert.deepEqual(restored.snapshot(id), game.snapshot(id));
  }
  assert.deepEqual(restored.completedRound, game.completedRound);
  return restored;
};

test("라이어의 역할·힌트·개인 투표와 추측 기회를 그대로 복원해 같은 제시어로 끝낸다", () => {
  let game = new LiarGame(players, { category: "겨울", word: "눈사람" });
  const liar = players.find(({ id }) => game.snapshot(id).role === "liar").id;
  const citizens = players.filter(({ id }) => id !== liar).map(({ id }) => id);
  // 이모지가 도중에 잘렸다면 차례를 소비하지 않고 다시 입력할 수 있다.
  assert.throws(() => game.act("A", { type: "clue", text: "🌙".slice(0, 1) }), /텍스트/);
  game.act("A", { type: "clue", text: "겨울이에요 ⛄" });
  game = restore(game);
  assert.equal(game.snapshot(liar).word, null);
  assert.equal(game.snapshot("관전자").word, null);
  assert.throws(() => game.act("A", { type: "clue", text: "재시도" }), /차례/);
  for (const id of ["B", "C"]) game.act(id, { type: "clue", text: "밖에 있어요" });
  game.act(citizens[0], { type: "vote", targetId: liar });
  game = restore(game);
  assert.equal(game.snapshot(citizens[0]).myVote, liar);
  assert.equal(game.snapshot(liar).myVote, null);
  assert.equal(game.snapshot("관전자").votesCast, 1);
  assert.throws(() => game.act(citizens[0], { type: "vote", targetId: liar }), /투표/);
  game.act(liar, { type: "vote", targetId: citizens[0] });
  game.act(citizens[1], { type: "vote", targetId: liar });
  game = restore(game);
  assert.equal(game.stage, "guess");
  assert.throws(() => game.act(citizens[0], { type: "guess", text: "눈사람" }), /라이어만/);
  game.act(liar, { type: "guess", text: "눈사람" });
  game = restore(game);
  assert.equal(game.completedRound.result.reason, "correctGuess");
  assert.deepEqual([...game.completedRound.pointsByParticipantId], [[liar, 1]]);
});

test("베스킨라빈스31은 저장된 마지막 숫자 다음부터 이어서 31을 말한 한 사람만 패배한다", () => {
  let game = new Baskin31Game(players);
  const firstMove = { type: "say", expectedLastNumber: 0, count: 2 };
  game.act("A", firstMove);
  game = restore(game);
  assert.throws(() => game.act("A", firstMove), /숫자가 바뀌/);
  assert.equal(game.snapshot().currentPlayerId, "B");
  assert.throws(() => game.act("관전자", { type: "say", expectedLastNumber: 2, count: 1 }), /관전/);
  while (game.stage !== "result") {
    const { currentPlayerId, lastNumber } = game.snapshot();
    game.act(currentPlayerId, { type: "say", expectedLastNumber: lastNumber, count: Math.min(3, 31 - lastNumber) });
  }
  game = restore(game);
  assert.equal(game.completedRound.result.loserId, "B");
  assert.deepEqual([...game.completedRound.pointsByParticipantId], [["A", 1], ["C", 1]]);
  assert.throws(() => game.act("B", firstMove), /끝난 판/);
});

test("한 장 더?는 비공개 덱 순서·개인 선택과 이미 귀환한 사람의 보석까지 복원한다", () => {
  const deck = [{ type: "gems", amount: 12 }, { type: "gems", amount: 18 }, { type: "trap", trap: "rock" }];
  let game = new OneMoreCardGame(players, () => deck);
  const choose = (id, choice) => {
    const { expeditionNumber, cards } = game.snapshot(id);
    return game.act(id, { type: "choose", expeditionNumber, cardNumber: cards.length, choice });
  };
  choose("A", "leave");
  game = restore(game);
  assert.deepEqual(game.snapshot("관전자").cards, deck.slice(0, 1));
  assert.equal(game.snapshot("관전자").myChoice, null);
  assert.equal(choose("A", "leave"), false);
  assert.throws(() => choose("A", "continue"), /이미 확정/);
  choose("B", "continue");
  choose("C", "continue");
  assert.deepEqual(game.snapshot("B").cards, deck.slice(0, 2));
  choose("B", "continue");
  game = restore(game);
  assert.throws(() => choose("A", "leave"), /이미 보석/);
  choose("C", "leave");
  assert.deepEqual(game.snapshot("B").cards, deck);
  choose("B", "leave");
  game = restore(game);
  assert.deepEqual(game.snapshot("관전자").expeditions[0].gains.map(row => row.gems), [4, 13, 13]);
  for (let expedition = 2; expedition <= 3; expedition++) {
    for (const { id } of players) choose(id, "leave");
  }
  game = restore(game);
  assert.deepEqual([...game.completedRound.pointsByParticipantId], [["B", 1], ["C", 1]]);
});
