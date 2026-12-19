import assert from "node:assert/strict";
import { test } from "node:test";
import { OddBidGame, scoreMission } from "../dist/games/oddbid/oddbid-game.js";
import { auctionItems, auctionMissions } from "../dist/games/oddbid/auction-catalog.js";

const players = ["가", "나", "다"].map(id => ({ id, nickname: "같은 이름" }));

test("원본 30종의 수집 임무와 일반 임무 2종은 실제 구매와 잔액 조건을 만족할 때만 보너스를 준다", () => {
  assert.equal(new Set(auctionItems.map(item => item.id)).size, 30);
  assert.equal(new Set(auctionMissions.map(mission => mission.id)).size, 32);
  for (const item of auctionItems) {
    const mission = auctionMissions.find(entry => entry.targetItem === item.id);
    assert.equal(scoreMission(mission, [item], 0), 60);
    assert.equal(scoreMission(mission, auctionItems.filter(other => other.id !== item.id), 100), 0);
  }
  const collector = auctionMissions.find(entry => entry.id === "collector");
  const thrifty = auctionMissions.find(entry => entry.id === "thrifty");
  assert.equal(scoreMission(collector, auctionItems.slice(0, 1), 100), 0);
  assert.equal(scoreMission(collector, auctionItems.slice(0, 2), 0), 50);
  assert.equal(scoreMission(thrifty, [], 100), 0);
  assert.equal(scoreMission(thrifty, auctionItems.slice(0, 1), 55), 0);
  assert.equal(scoreMission(thrifty, auctionItems.slice(0, 1), 60), 45);
});

test("세션별 비밀 임무와 잔액을 유지하고 다섯 물건마다 유효한 입찰만 한 번 정산한다", t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const set = new OddBidGame(players);
  const first = set.snapshot("가");
  assert.equal(first.endsAt, now + 25_000);
  const missions = players.map(({ id }) => set.snapshot(id).myMission);
  assert.equal(new Set(missions.map(mission => mission.id)).size, 3);
  assert.deepEqual(set.snapshot("가").myMission, first.myMission);
  const spectator = set.snapshot("관전자");
  assert.equal(spectator.myMission, null);
  assert.deepEqual(spectator.standings, []);
  for (const mission of missions) assert.ok(!JSON.stringify(spectator).includes(mission.title));
  const bid = (id, amount, auctionId = first.auctionId) => set.act(id, { type: "bid", auctionId, amount });
  assert.throws(() => bid("관전자", 5), /관전/);
  for (const amount of ["5", 1, -5, 0, 1.5, 105, NaN]) assert.throws(() => bid("가", amount));
  assert.equal(set.snapshot("가").highestBid, 0);
  assert.equal(set.nextDeadline, first.endsAt);
  bid("가", 5);
  const firstBidDeadline = now + 10_000;
  assert.equal(set.snapshot("나").endsAt, firstBidDeadline);
  assert.throws(() => bid("가", 10), /최고 입찰자/);
  assert.throws(() => bid("나", 5), /최고가/);
  bid("나", 10);
  assert.deepEqual(set.snapshot("관전자").bidHistory, [
    { playerId: "나", amount: 10 }, { playerId: "가", amount: 5 },
  ]);
  assert.deepEqual(set.snapshot("가").players.map(player => player.coins), [100, 100, 100]);

  now = firstBidDeadline;
  assert.throws(() => bid("다", 15), /마감/);
  assert.ok(set.advance(now));
  assert.equal(set.advance(now), false);
  assert.deepEqual(set.snapshot("나").lotResults, [{ lotNumber: 1, item: first.item, price: 10, winnerId: "나" }]);
  assert.deepEqual(set.snapshot("나").players.map(player => player.coins), [100, 90, 100]);
  now += 4_000;
  set.advance(now);
  const second = set.snapshot("가");
  assert.equal(second.lotNumber, 2);
  assert.equal(second.endsAt, now + 25_000);
  assert.deepEqual(second.bidHistory, []);
  assert.notEqual(second.auctionId, first.auctionId);
  assert.throws(() => bid("다", 15), /물건이 바뀌었어요/);
  assert.throws(() => bid("나", 95, second.auctionId), /보유 코인/);
  assert.equal(set.snapshot("나").highestBid, 0);

  now = firstBidDeadline + 4 * 29_000;
  set.advance(now);
  const fifth = set.snapshot("다");
  assert.equal(fifth.stage, "reveal");
  assert.deepEqual(fifth.standings, []);
  assert.equal(new Set(fifth.lotResults.map(lot => lot.item.id)).size, 5);
  assert.equal(set.canCancel, false);
  assert.equal(set.completedRound, null);
  assert.ok(fifth.lotResults.slice(1).every(lot => lot.price === 0 && lot.winnerId === null));
  now += 4_000;
  set.advance(now);
  const final = set.snapshot("관전자");
  assert.equal(final.stage, "result");
  assert.equal(final.auctionId, null);
  assert.equal(final.endsAt, null);
  assert.deepEqual(final.standings.map(row => row.rank), [1, 2, 2]);
  const winner = final.standings[0];
  assert.equal(winner.playerId, "나");
  assert.equal(winner.total, 90 + first.item.value + scoreMission(missions[1], [first.item], 90));
  assert.deepEqual([...set.completedRound.pointsByParticipantId], [["나", 1]]);
  assert.equal(set.completedRound.finishedAt, new Date(now).toISOString());
  assert.equal(set.advance(now + 999_999), false);
});

test("한 명이 과다 지불하면 남은 공동 1위들만 각 1점을 받고 늦은 시간 진행도 같은 시각에 종료한다", t => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const set = new OddBidGame(players);
  const first = set.snapshot("가");
  // 한 개만 사서 잔액이 0인 사람에게는 이 물건의 특정 수집 임무만 보너스가 가능하다.
  const buyer = players.find(({ id }) => set.snapshot(id).myMission.targetItem !== first.item.id);
  set.act(buyer.id, { type: "bid", amount: 100, auctionId: first.auctionId });
  set.advance(now + 999_999);
  assert.deepEqual(set.completedRound.result.standings.map(row => row.rank), [1, 1, 3]);
  const winners = players.filter(player => player !== buyer).map(player => [player.id, 1]);
  assert.deepEqual([...set.completedRound.pointsByParticipantId], winners);
  assert.equal(set.completedRound.finishedAt, new Date(now + 10_000 + 120_000).toISOString());
});

test("잔액이 달라도 총점이 같으면 전원 공동 1위로 정산한다", () => {
  const set = new OddBidGame(players);
  const first = set.snapshot("가");
  const buyer = players.find(({ id }) => {
    const mission = set.snapshot(id).myMission;
    return mission.id !== "thrifty" && mission.targetItem !== first.item.id;
  });
  set.act(buyer.id, { type: "bid", amount: first.item.value, auctionId: first.auctionId });
  set.advance(set.nextDeadline + 120_000);
  const { standings } = set.completedRound.result;
  assert.equal(new Set(standings.map(row => row.coins)).size, 2);
  assert.deepEqual(standings.map(row => [row.rank, row.total]), [[1, 100], [1, 100], [1, 100]]);
  assert.deepEqual([...set.completedRound.pointsByParticipantId.values()], [1, 1, 1]);
});

test("마감 1초 전 입찰과 후속 입찰마다 10초가 다시 주어지고, 복원 후에도 최종 마감에 한 번만 낙찰한다", t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let game = new OddBidGame(players);
  const viewers = [...players.map(player => player.id), "관전자"];
  const restore = () => {
    const before = viewers.map(id => game.snapshot(id));
    const previous = game.completedRound;
    const state = JSON.parse(JSON.stringify(game.persist()));
    game = OddBidGame.restore(state);
    assert.deepEqual(viewers.map(id => game.snapshot(id)), before);
    assert.deepEqual(game.completedRound, previous);
  };
  const first = game.snapshot("가");
  const offer = (id, amount) => game.act(id, { type: "bid", amount, auctionId: first.auctionId });
  now = first.endsAt - 1_000;
  offer("가", 10);
  const firstBidDeadline = now + 10_000;
  assert.equal(game.snapshot("나").endsAt, firstBidDeadline);
  now = first.endsAt;
  assert.equal(game.advance(now), false);
  offer("나", 15);
  const secondBidDeadline = now + 10_000;
  assert.equal(game.snapshot("가").endsAt, secondBidDeadline);
  restore();
  now = firstBidDeadline;
  assert.equal(game.advance(now), false);
  assert.throws(() => offer("나", 20), /최고 입찰자/);
  assert.equal(game.nextDeadline, secondBidDeadline);
  assert.equal(game.snapshot("관전자").myMission, null);
  offer("가", 20);
  const finalBidDeadline = now + 10_000;
  assert.equal(game.snapshot("관전자").endsAt, finalBidDeadline);
  now = finalBidDeadline;
  assert.throws(() => offer("다", 25), /마감/);
  assert.ok(game.advance(now));
  restore();
  assert.equal(game.snapshot("가").lotResults[0].winnerId, "가");
  assert.equal(game.snapshot("가").players[0].coins, 80);
  assert.equal(game.advance(now), false);
  const plannedItems = game.persist().lots.map(lot => lot.id);
  now += 4_000;
  game.advance(now);
  restore();
  assert.throws(() => offer("다", 25), /물건이 바뀌었어요/);
  now += 200_000;
  game.advance(now);
  restore();
  const final = game.snapshot("관전자");
  assert.deepEqual(final.lotResults.map(lot => lot.item.id), plannedItems);
  assert.deepEqual(final.players.map(player => player.coins), [80, 100, 100]);
  assert.equal(game.completedRound.finishedAt, new Date(finalBidDeadline + 120_000).toISOString());
  assert.equal(game.advance(now), false);
});

test("진행 중인 경매에 마감이나 유효한 출품 순서가 없으면 복원을 거절한다", () => {
  const state = new OddBidGame(players).persist();
  assert.throws(() => OddBidGame.restore({ ...state, deadline: null }));
  assert.throws(() => OddBidGame.restore({ ...state, lotIndex: -1 }));
});
