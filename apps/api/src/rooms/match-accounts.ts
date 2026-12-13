import type { HistoryRow } from "../account-history/account-history.service.js";

type MatchStanding = { id: string; score: number; nickname: string; memberNumber: number };
type MatchIdentity = Pick<HistoryRow, "roomId" | "matchNumber" | "gameId" | "finishedAt">;

// 한 경기에서 처음 완료한 판을 기준으로 방 참가자와 개인 전적 소유자를 연결한다.
export class MatchAccounts {
  private readonly firstAccounts = new Map<string, string | null>();
  private readonly seatByAccount = new Map<string, string>();

  // 재시작 전 완료된 판의 참가·계정 귀속 순서를 그대로 복원한다.
  constructor(entries: readonly (readonly [string, string | null])[] = []) {
    this.includeCompletedRound(new Map(entries));
  }

  // 미완료 판은 제외하고 실제로 완료한 참가자의 최초 계정만 저장한다.
  completedSeats() {
    return [...this.firstAccounts.entries()];
  }

  // 판 시작 명단은 방 입장 순서이므로 두 자리가 동시에 끝나면 앞선 자리를 선택한다.
  includeCompletedRound(accountsAtStart: ReadonlyMap<string, string | null>) {
    for (const [participantId, accountId] of accountsAtStart) {
      if (this.firstAccounts.has(participantId)) continue;
      this.firstAccounts.set(participantId, accountId);
      if (accountId && !this.seatByAccount.has(accountId)) {
        this.seatByAccount.set(accountId, participantId);
      }
    }
  }

  // 우승자와 경기 점수를 실제로 참여한 계정마다 한 건의 저장 데이터로 만든다.
  results(match: MatchIdentity, standings: MatchStanding[], winners: string[]): HistoryRow[] {
    const rows: HistoryRow[] = [];
    const winnerIds = new Set(winners);
    for (const entry of standings) {
      const userId = this.firstAccounts.get(entry.id);
      if (userId && this.seatByAccount.get(userId) === entry.id) {
        rows.push({ ...match, userId, won: winnerIds.has(entry.id), score: entry.score });
      }
    }
    return rows;
  }

  // 같은 계정의 복수 참가와 저장 대기를 해당 계정으로 접속한 참가자에게만 안내한다.
  notice(participantId: string, userId: string, standings: MatchStanding[], pending: boolean): string | null {
    if (this.firstAccounts.get(participantId) !== userId) return null;
    const chosen = this.seatByAccount.get(userId);
    if (chosen !== participantId) {
      const seat = standings.find(entry => entry.id === chosen);
      if (seat) return `이번 경기의 내 전적에는 ${seat.nickname}(입장 ${seat.memberNumber}번)의 결과가 기록돼요.`;
    }
    return pending ? "개인 전적을 저장하고 있어요. 연결이 복구되면 자동으로 반영돼요." : null;
  }
}
