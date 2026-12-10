type ScoringMember = {
  participant: { id: string; nickname: string };
  matchScore: number;
  totalScore: number;
};

/**
 * 게임 서버가 확정한 참가자별 득점을 경기와 방 점수에 함께 더하고 이번 경기의 목표 도달자를 반환한다.
 * @example const winners = applyRoundPoints(members, new Map([[playerId, 1]]), 3);
 */
export const applyRoundPoints = (
  members: Iterable<ScoringMember>, pointsByParticipantId: ReadonlyMap<string, number>, targetScore: number,
): string[] => {
  const winnerIds: string[] = [];
  for (const member of members) {
    const points = pointsByParticipantId.get(member.participant.id);
    if (points === undefined) continue;
    member.matchScore += points;
    member.totalScore += points;
    if (member.matchScore >= targetScore) winnerIds.push(member.participant.id);
  }
  return winnerIds;
};

/**
 * 경기 또는 종합 점수로 순위를 매긴다. 동점자는 처음 입장한 순서대로 같은 순위에 나열한다.
 * @example const standings = rankMembers(room.participantsBySession.values(), "totalScore");
 */
export const rankMembers = (members: Iterable<ScoringMember>, scoreField: "matchScore" | "totalScore") => {
  const entries = [...members].map((member, index) => ({
    id: member.participant.id, nickname: member.participant.nickname, memberNumber: index + 1, score: member[scoreField],
  })).sort((a, b) => b.score - a.score || a.memberNumber - b.memberNumber);
  let rank = 0;
  return entries.map((entry, index) => {
    if (entry.score !== entries[index - 1]?.score) rank = index + 1;
    return { ...entry, rank };
  });
};
