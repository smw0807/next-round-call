import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRoundPoints, rankMembers } from "../dist/rooms/room-scoring.js";

test("게임마다 배점이 달라도 A의 첫 경기 3점과 B의 다음 경기 5점을 방 순위에 합산한다", () => {
  const members = ["A", "B", "C"].map(id => ({
    participant: { id, nickname: id }, matchScore: 0, totalScore: 0,
  }));
  // 라이어 게임에서 A가 세 판을 이긴다.
  for (let round = 1; round <= 3; round++) {
    const winners = applyRoundPoints(members, new Map([["A", 1]]), 3);
    assert.deepEqual(winners, round === 3 ? ["A"] : []);
  }
  const first = rankMembers(members, "matchScore");
  for (const member of members) member.matchScore = 0;
  // 다른 게임이 B에게 5점을 지급하는 경우에도 같은 정산 함수를 사용한다.
  assert.deepEqual(applyRoundPoints(members, new Map([["B", 5]]), 5), ["B"]);
  assert.deepEqual(rankMembers(members, "totalScore").map(({ id, score, rank }) => [id, score, rank]), [
    ["B", 5, 1], ["A", 3, 2], ["C", 0, 3],
  ]);
  assert.deepEqual(first.map(({ id, score }) => [id, score]), [["A", 3], ["B", 0], ["C", 0]]);
  assert.deepEqual(rankMembers(members, "matchScore").map(({ id, score }) => [id, score]),
    [["B", 5], ["A", 0], ["C", 0]]);
});
