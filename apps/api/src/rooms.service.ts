import { randomUUID } from "node:crypto";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";

type Participant = { id: string; nickname: string; isHost: boolean };
type Connection = { closed: boolean; expiresAt: number };
type Membership = {
  participant: Participant;
  joiningUntil: number;
  connections: Map<string, Connection>;
};
type Room = { id: string; phase: "waiting" | "playing"; participantsBySession: Map<string, Membership> };

const presenceTimeoutMs = 15_000;
const closedConnectionRetentionMs = 60_000;

/**
 * 방 생성·입장 직후에는 대기실이 첫 접속 확인을 보낼 동안만 임시로 표시한다.
 * @example const host = createMembership("별", true);
 */
const createMembership = (nickname: string, isHost: boolean): Membership => ({
  participant: { id: randomUUID(), nickname, isHost },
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

@Injectable()
export class RoomsService {
  private readonly rooms = new Map<string, Room>();

  // 방과 첫 참가자를 함께 등록하고 방장 권한은 서버에서 부여한다.
  create(session: string, input: unknown) {
    const nickname = parseNickname(input);
    const host = createMembership(nickname, true);
    const room: Room = { id: randomUUID(), phase: "waiting", participantsBySession: new Map([[session, host]]) };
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

  // 해당 방을 만든 참가자만 게임을 시작할 수 있으며 재시도해도 진행 상태를 유지한다.
  start(id: string, session?: string) {
    const room = this.findRoom(id);
    const viewer = this.requireMember(room, session);
    if (!viewer.participant.isHost) throw new ForbiddenException("방장만 게임을 시작할 수 있습니다.");
    room.phase = "playing";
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

  // 응답에는 각 참가자의 공개 정보와 요청자의 참가자 ID만 담는다.
  private snapshot(room: Room, viewer: Membership) {
    const now = Date.now();
    const participants = [...room.participantsBySession.values()]
      .filter((member) => isPresent(member, now))
      .map((member) => member.participant);
    return { roomId: room.id, phase: room.phase, viewerId: viewer.participant.id, participants };
  }
}
