import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { LiarGame, type CompletedLiarRound } from "../games/liar/liar-game.js";
import { applyRoundPoints, rankMembers } from "./room-scoring.js";

type Participant = { id: string; nickname: string; isHost: boolean };
type Connection = { closed: boolean; expiresAt: number };
type Membership = {
  participant: Participant;
  totalScore: number;
  matchScore: number;
  joiningUntil: number;
  connections: Map<string, Connection>;
};
type CompletedMatch = {
  matchNumber: number;
  gameId: LiarGame["kind"];
  targetScore: number;
  winnerIds: string[];
  leaderboard: ReturnType<typeof rankMembers>;
};
type Room = {
  id: string;
  phase: "waiting" | "playing" | "finished";
  matchNumber: number;
  matchGameId: LiarGame["kind"] | null;
  matchHistory: readonly CompletedMatch[];
  targetScore: number;
  finalWinnerIds: string[];
  participantsBySession: Map<string, Membership>;
  game: LiarGame | null;
  gameRevision: number;
  previousResult: CompletedLiarRound | null;
};

const presenceTimeoutMs = 15_000;
const closedConnectionRetentionMs = 60_000;

/**
 * 방 생성·입장 직후에는 대기실이 첫 접속 확인을 보낼 동안만 임시로 표시한다.
 * @example const host = createMembership("별", true);
 */
const createMembership = (nickname: string, isHost: boolean): Membership => ({
  participant: { id: randomUUID(), nickname, isHost },
  totalScore: 0,
  matchScore: 0,
  joiningUntil: Date.now() + presenceTimeoutMs,
  connections: new Map(),
});

/**
 * 세션과 별도로 각 대기실 문서가 만든 연결 식별자의 형식을 확인한다.
 * @example const connectionId = parseConnectionId(body.connectionId);
 */
const parseConnectionId = (value: unknown): string => {
  if (typeof value !== "string" || !/^[a-f0-9]{32}$/.test(value)) {
    throw new BadRequestException("대기실 연결 정보를 확인할 수 없습니다.");
  }
  return value;
};

/**
 * 유효 기간이 지난 연결을 정리하고 이 참가자의 대기실이 하나라도 열려 있는지 확인한다.
 * @example const online = isPresent(member, Date.now());
 */
const isPresent = (member: Membership, now: number): boolean => {
  let online = member.joiningUntil > now;
  for (const [id, connection] of member.connections) {
    if (connection.expiresAt <= now) member.connections.delete(id);
    else if (!connection.closed) online = true;
  }
  return online;
};

/**
 * 닉네임의 바깥 공백을 제거하고 표시 가능한 길이와 줄바꿈을 검사한다.
 * @example parseNickname("  소라  ") // "소라"
 */
const parseNickname = (input: unknown): string => {
  if (typeof input !== "string") {
    throw new BadRequestException("닉네임을 문자로 입력해 주세요.");
  }
  if (/[\p{Cc}\u2028\u2029]/u.test(input)) {
    throw new BadRequestException("닉네임은 줄바꿈이나 제어문자 없이 입력해 주세요.");
  }
  const nickname = input.trim();
  if (!nickname || [...nickname].length > 12) {
    throw new BadRequestException("닉네임은 앞뒤 공백을 빼고 1~12자로 입력해 주세요.");
  }
  return nickname;
};

/**
 * 게임 요청에서 JSON 객체의 속성을 안전하게 읽는다.
 * @example if (isGameInput(body)) { const gameId = body.gameId; }
 */
const isGameInput = (input: unknown): input is Record<string, unknown> =>
  input !== null && typeof input === "object" && !Array.isArray(input);

/**
 * 대기실 설정과 새 경기 선택에서 동일한 범위의 목표 점수를 허용한다.
 * @example const target = parseTargetScore(input.targetScore);
 */
const parseTargetScore = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new BadRequestException("목표 점수는 1 이상의 안전한 정수로 입력해 주세요.");
  }
  return value;
};

/**
 * 요청을 보낸 화면의 상태 번호를 확인해 다른 탭에서 바꾼 설정을 보존한다.
 * @example requireCurrentRevision(room.gameRevision, input.expectedRevision);
 */
const requireCurrentRevision = (current: number, expected: unknown) => {
  if (typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0) {
    throw new BadRequestException("게임 상태 번호를 확인해 주세요.");
  }
  if (current !== expected) {
    throw new ConflictException("방 상태가 바뀌었어요. 현재 상태를 확인하고 다시 시도해 주세요.");
  }
};

@Injectable()
export class RoomsService {
  private readonly rooms = new Map<string, Room>();

  // 방과 첫 참가자를 함께 등록하고 방장 권한은 서버에서 부여한다.
  create(session: string, input: unknown) {
    const nickname = parseNickname(input);
    const host = createMembership(nickname, true);
    const room: Room = {
      id: randomUUID(), phase: "waiting", participantsBySession: new Map([[session, host]]),
      matchNumber: 1, matchGameId: null, matchHistory: [],
      targetScore: 3, finalWinnerIds: [], game: null, gameRevision: 0, previousResult: null,
    };
    this.rooms.set(room.id, room);
    return this.snapshot(room, host);
  }

  // 같은 세션의 입장은 첫 성공 시 정해진 참가자와 닉네임을 유지한다.
  join(id: string, session: string, input: unknown) {
    const room = this.findRoom(id);
    const nickname = parseNickname(input);
    let member = room.participantsBySession.get(session);
    if (!member) {
      member = createMembership(nickname, false);
      room.participantsBySession.set(session, member);
    } else if (!isPresent(member, Date.now())) {
      member.joiningUntil = Date.now() + presenceTimeoutMs;
    }
    return this.snapshot(room, member);
  }

  // 방에 입장한 세션인지 확인한 뒤 현재 목록을 반환한다.
  read(id: string, session?: string) {
    const room = this.findRoom(id);
    return this.snapshot(room, this.requireMember(room, session));
  }

  // 목표 점수는 방장이 게임 시작 전에만 바꿀 수 있다.
  setTargetScore(id: string, session: string | undefined, input: unknown) {
    const room = this.findRoom(id);
    const viewer = this.requireMember(room, session);
    if (!viewer.participant.isHost) throw new ForbiddenException("방장만 목표 점수를 설정할 수 있어요.");
    if (room.phase !== "waiting") throw new ConflictException("목표 점수는 게임 시작 전에만 바꿀 수 있어요.");
    const settings = isGameInput(input) ? input : {};
    const targetScore = parseTargetScore(settings.targetScore);
    requireCurrentRevision(room.gameRevision, settings.expectedRevision);
    if (room.targetScore !== targetScore) {
      room.targetScore = targetScore;
      room.gameRevision++;
    }
    return this.snapshot(room, viewer);
  }

  // 방장이 이미 시작한 방에 요청을 재시도하면 종료 여부를 포함한 현재 상태를 반환한다.
  start(id: string, session?: string, expectedRevision?: unknown) {
    const room = this.findRoom(id);
    const viewer = this.requireMember(room, session);
    if (!viewer.participant.isHost) throw new ForbiddenException("방장만 게임을 시작할 수 있습니다.");
    if (room.phase === "waiting") {
      if (expectedRevision !== undefined) requireCurrentRevision(room.gameRevision, expectedRevision);
      room.phase = "playing";
    }
    return this.snapshot(room, viewer);
  }

  // 방장이 확인한 상태가 아직 유효할 때 현재 접속 중인 참가자들로 새 판을 연다.
  selectGame(id: string, session: string | undefined, input: unknown) {
    const room = this.findRoom(id);
    const viewer = this.requireMember(room, session);
    if (!viewer.participant.isHost) throw new ForbiddenException("방장만 게임을 선택할 수 있어요.");
    if (room.phase !== "playing" || (room.game && room.game.stage !== "result")) {
      throw new ConflictException("현재 방 상태에서는 새 판을 시작할 수 없어요.");
    }
    const game = this.prepareRound(room, viewer, input);
    room.game = game;
    room.matchGameId = game.kind;
    room.gameRevision++;
    return this.snapshot(room, viewer);
  }

  // 종료 상태에서 새 경기의 첫 판을 준비할 수 있을 때만 이번 경기 점수와 목표를 바꾼다.
  startMatch(id: string, session: string | undefined, input: unknown) {
    const room = this.findRoom(id);
    const viewer = this.requireMember(room, session);
    if (!viewer.participant.isHost) throw new ForbiddenException("방장만 새 게임을 시작할 수 있어요.");
    if (room.phase !== "finished") throw new ConflictException("이번 경기가 끝난 뒤 새 게임을 시작할 수 있어요.");
    const targetScore = parseTargetScore(isGameInput(input) ? input.targetScore : undefined);
    const game = this.prepareRound(room, viewer, input);

    for (const member of room.participantsBySession.values()) member.matchScore = 0;
    room.phase = "playing";
    room.matchNumber++;
    room.matchGameId = game.kind;
    room.targetScore = targetScore;
    room.finalWinnerIds = [];
    room.game = game;
    room.gameRevision++;
    return this.snapshot(room, viewer);
  }

  // 방의 세션으로 제출자를 식별하고 이전 판에서 재시도한 요청을 거절한다.
  actInGame(id: string, roundId: string, session: string | undefined, input: unknown) {
    const room = this.findRoom(id);
    const viewer = this.requireMember(room, session);
    if (room.phase === "finished") throw new ConflictException("최종 승자가 정해져 게임이 끝났어요.");
    const game = room.game;
    if (!game || game.roundId !== roundId) throw new ConflictException("현재 진행 중인 판을 확인해 주세요.");
    if (!isGameInput(input)) throw new BadRequestException("게임 행동을 확인해 주세요.");
    if (input.type === "cancel") {
      if (!viewer.participant.isHost) throw new ForbiddenException("방장만 진행 중인 판을 중단할 수 있어요.");
      if (game.stage === "result") throw new ConflictException("이미 끝난 판이에요.");
      room.game = null;
    } else {
      game.act(viewer.participant.id, input);
      this.settleRound(room, game);
    }
    room.gameRevision++;
    return this.snapshot(room, viewer);
  }

  // 현재 문서의 접속만 갱신하고 최근에 닫힌 문서의 지연 요청은 무시한다.
  heartbeat(id: string, session: string | undefined, input: unknown) {
    const room = this.findRoom(id);
    const viewer = this.requireMember(room, session);
    const connectionId = parseConnectionId(input);
    const connection = viewer.connections.get(connectionId);
    const now = Date.now();
    viewer.joiningUntil = 0;
    if (!connection?.closed || connection.expiresAt <= now) {
      viewer.connections.set(connectionId, { closed: false, expiresAt: now + presenceTimeoutMs });
    }
    return this.snapshot(room, viewer);
  }

  // 페이지 종료 알림은 그 문서만 닫고 같은 세션의 다른 탭과 참가자 신원은 유지한다.
  leave(id: string, session: string | undefined, input: unknown) {
    const member = this.requireMember(this.findRoom(id), session);
    const connectionId = parseConnectionId(input);
    member.joiningUntil = 0;
    member.connections.set(connectionId, { closed: true, expiresAt: Date.now() + closedConnectionRetentionMs });
  }

  // 현재 방에 등록된 세션만 목록과 접속 상태에 접근할 수 있다.
  private requireMember(room: Room, session?: string) {
    const member = session ? room.participantsBySession.get(session) : undefined;
    if (!member) throw new ForbiddenException("방에 입장해야 참가자를 볼 수 있습니다.");
    return member;
  }

  // 현재 API 프로세스가 보관 중인 방을 찾는다.
  private findRoom(id: string) {
    const room = this.rooms.get(id);
    if (!room) throw new NotFoundException("방을 찾을 수 없습니다. 초대 링크를 확인해 주세요.");
    return room;
  }

  // 같은 시점의 탭 접속 기한을 기준으로 참가자를 한 번씩 집계한다.
  private presentParticipants(room: Room) {
    const now = Date.now();
    return [...room.participantsBySession.values()]
      .filter((member) => isPresent(member, now))
      .map((member) => member.participant);
  }

  // 첫 판과 후속 판의 입력·접속 조건을 공통으로 검사하고 공개 가능한 참가자 정보만 게임에 전달한다.
  private prepareRound(room: Room, viewer: Membership, input: unknown) {
    if (!isGameInput(input) || input.gameId !== "liar") {
      throw new BadRequestException("지원하는 게임을 선택해 주세요.");
    }
    requireCurrentRevision(room.gameRevision, input.expectedRevision);
    if (room.phase === "playing" && room.matchGameId !== null && room.matchGameId !== input.gameId) {
      throw new ConflictException("이번 경기에서 선택한 게임으로 다음 판을 시작해 주세요.");
    }
    const players = this.presentParticipants(room).map(({ id, nickname }) => ({ id, nickname }));
    if (players.length < 3 || !players.some((player) => player.id === viewer.participant.id)) {
      throw new ConflictException("방장을 포함해 3명 이상 접속해야 라이어 게임을 시작할 수 있어요.");
    }
    return new LiarGame(players);
  }

  // 마지막으로 정산한 판의 ID와 점수를 함께 갱신해 재시도에도 같은 결과를 유지한다.
  private settleRound(room: Room, game: LiarGame) {
    const completed = game.completedRound;
    if (!completed || room.previousResult?.roundId === completed.result.roundId) return;
    const finalWinnerIds = applyRoundPoints(room.participantsBySession.values(), completed.pointsByParticipantId, room.targetScore);
    if (finalWinnerIds.length > 0) {
      room.finalWinnerIds = finalWinnerIds;
      room.phase = "finished";
      const finishedMatch: CompletedMatch = {
        matchNumber: room.matchNumber, gameId: game.kind, targetScore: room.targetScore,
        winnerIds: finalWinnerIds, leaderboard: rankMembers(room.participantsBySession.values(), "matchScore"),
      };
      room.matchHistory = [...room.matchHistory, finishedMatch];
    }
    room.previousResult = completed.result;
  }

  // 응답은 요청자의 세션에 맞춰 구성하고 라운드 내부의 전체 역할·투표 정보는 보관한다.
  private snapshot(room: Room, viewer: Membership) {
    const viewerId = viewer.participant.id;
    return {
      roomId: room.id, phase: room.phase, viewerId, participants: this.presentParticipants(room),
      targetScore: room.targetScore, finalWinnerIds: room.finalWinnerIds,
      matchNumber: room.matchNumber, matchGameId: room.matchGameId, matchHistory: room.matchHistory,
      matchLeaderboard: rankMembers(room.participantsBySession.values(), "matchScore"),
      leaderboard: rankMembers(room.participantsBySession.values(), "totalScore"),
      gameRevision: room.gameRevision, game: room.game?.snapshot(viewerId) ?? null, previousResult: room.previousResult,
    };
  }
}
