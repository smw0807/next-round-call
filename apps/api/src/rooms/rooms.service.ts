import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnApplicationBootstrap } from "@nestjs/common";
import { AccountHistoryService } from "../account-history/account-history.service.js";
import { Baskin31Game } from "../games/baskin-31/baskin-31-game.js";
import { LiarGame } from "../games/liar/liar-game.js";
import { LiarWordPool } from "../games/liar/liar-word-pool.js";
import { NunchiNumberGame } from "../games/nunchi-number/nunchi-number-game.js";
import { OddBidGame } from "../games/oddbid/oddbid-game.js";
import { OneMoreCardGame } from "../games/one-more-card/one-more-card-game.js";
import { GuestSessionsService } from "../guest-sessions/guest-sessions.service.js";
import { roomRetentionMs, retentionSweepIntervalMs } from "./room-retention.js";
import { MatchAccounts } from "./match-accounts.js";
import { applyRoundPoints, rankMembers } from "./room-scoring.js";
import { createMembership, presenceTimeoutMs, restoreRoom, serializeRoom, type Account, type CompletedMatch, type Membership, type Room, type RoomGame, type TimedGame } from "./room-state.js";
import { RoomStorage, RoomStorageConflict } from "../room-storage/room-storage.js";

const closedConnectionRetentionMs = 60_000;
const hostReconnectGraceMs = 5_000;
const maxRoundPlayers = 10;
const gameRequirements = {
  liar: { name: "단어 라이어", minPlayers: 3 },
  oddbid: { name: "OddBid 경매", minPlayers: 3 },
  "nunchi-number": { name: "눈치 넘버", minPlayers: 3 },
  "baskin-31": { name: "베스킨라빈스31", minPlayers: 2 },
  "one-more-card": { name: "한 장 더?", minPlayers: 2 },
} satisfies Record<RoomGame["kind"], { name: string; minPlayers: number }>;

/**
 * 지원하는 게임 ID만 선택과 재경기 요청에서 허용한다.
 * @example isGameId("baskin-31")
 */
const isGameId = (value: unknown): value is RoomGame["kind"] =>
  typeof value === "string" && Object.hasOwn(gameRequirements, value);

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
  if (/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(input)) {
    throw new BadRequestException("닉네임은 줄바꿈 없이 표시 가능한 문자로 입력해 주세요.");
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
export class RoomsService implements OnModuleDestroy, OnApplicationBootstrap {
  private readonly logger = new Logger(RoomsService.name);
  private readonly rooms = new Map<string, Room>();
  private readonly operations = new Map<string, Promise<void>>();
  private accountRequestNumber = 0;
  private stopping = false;
  private recoveryTimer?: NodeJS.Timeout;
  private recovering?: Promise<void>;
  private cleanupTimer?: NodeJS.Timeout;
  private cleaning?: Promise<void>;

  constructor(
    private readonly history: AccountHistoryService, private readonly storage?: RoomStorage,
    private readonly sessions?: GuestSessionsService,
  ) {}

  // API가 켜지면 브라우저의 첫 폴링 전에도 경매와 눈치 넘버의 시계를 복구한다.
  onApplicationBootstrap() {
    if (this.storage?.enabled) this.recovering = this.resumeTimers(this.storage);
    this.cleaning = this.cleanExpired();
  }

  // 요청이 끊겨도 방과 세션을 주기적으로 정리한다. DB 장애 후에도 다음 주기에 다시 시도한다.
  private async cleanExpired() {
    const now = Date.now();
    try {
      for (const room of this.rooms.values()) {
        if (room.lastActivityAt + roomRetentionMs > now || this.operations.has(room.id)) continue;
        // 밀린 타이머 정산은 별도의 게임 타이머가 원래 마감 시각으로 처리한다.
        if (this.hasPendingDeadline(room)) continue;
        this.discardRoom(room);
      }
      this.sessions?.purgeLocalSessions(now);
      if (this.storage?.enabled) await this.storage.cleanupExpired();
    } catch {
      this.logger.warn("만료된 방과 게스트 세션 정리를 다시 시도합니다.");
    } finally {
      if (!this.stopping) {
        this.cleanupTimer = setTimeout(() => { this.cleaning = this.cleanExpired(); }, retentionSweepIntervalMs).unref();
      }
    }
  }

  // DB 응답을 기다리는 타이머 정산은 성공하거나 기존 커밋을 확인할 때까지 유지한다.
  private hasPendingDeadline(room: Room) {
    return room.game && "nextDeadline" in room.game &&
      (room.game.roundId !== room.previousResult?.roundId || room.retrySave);
  }

  // 저장소의 만료 시각과 같은 기준으로 캐시와 게임 타이머도 함께 제거한다.
  private discardRoom(room: Room) {
    clearTimeout(room.gameTimer);
    this.rooms.delete(room.id);
  }

  // 입력 재시도와 접속 폴링은 방의 수명을 늘리지 않는다. 지연 정산에는 원래 종료 시각을 쓴다.
  private recordActivity(room: Room, activityAt = Date.now()) {
    room.lastActivityAt = Math.max(room.lastActivityAt, activityAt);
    this.sessions?.retainLocalMembers(room.participantsBySession.keys(), room.lastActivityAt + roomRetentionMs);
  }

  // 방마다 독립적으로 복구하며 DB가 잠시 끊긴 경우 다음 시도에 누락된 타이머를 다시 찾는다.
  private async resumeTimers(storage: RoomStorage) {
    let retry = false;
    try {
      for (const id of await storage.pendingTimedRooms()) {
        if (this.stopping) return;
        try {
          await this.withRoom(id, () => {
            const room = this.rooms.get(id);
            if (room) this.syncGame(room);
          }, true);
        } catch {
          retry = true;
        }
      }
    } catch {
      retry = true;
    }
    if (retry && !this.stopping) {
      this.logger.warn("저장된 게임의 마감 시각을 다시 확인합니다.");
      this.scheduleTimerRecovery(storage);
    }
  }

  // 장애가 겹쳐도 하나의 복구 작업만 예약하고, 진행 중인 부팅 복구가 끝난 뒤 실행한다.
  private scheduleTimerRecovery(storage: RoomStorage) {
    if (this.stopping || this.recoveryTimer) return;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = undefined;
      this.recovering = Promise.resolve(this.recovering).then(() => {
        if (!this.stopping) return this.resumeTimers(storage);
      });
    }, 5_000).unref();
  }

  // 저장된 판을 캐시에 올릴 때마다 마감도 함께 예약해 접속자가 없어도 이어간다.
  private cacheRoom(room: Room) {
    this.rooms.set(room.id, room);
    if (room.game && "nextDeadline" in room.game) this.scheduleGame(room, room.game);
    return room;
  }

  // 같은 방의 HTTP 요청과 게임 타이머를 저장 완료까지 순서대로 처리한다. 다른 방은 기다리지 않는다.
  async withRoom<T>(id: string, action: () => T | Promise<T>, recoveringDeadline = false): Promise<T> {
    if (!this.storage?.enabled) return action();
    const storage = this.storage;
    const previous = this.operations.get(id) ?? Promise.resolve();
    const result = previous.then(async () => {
      let room = this.rooms.get(id);
      if (!room) {
        const saved = await storage.load(id, recoveringDeadline);
        if (!saved) throw new NotFoundException("방을 찾을 수 없습니다. 초대 링크를 확인해 주세요.");
        room = this.cacheRoom(restoreRoom(id, saved));
      }
      if (!recoveringDeadline) this.findRoom(id);
      // 커밋 결과가 불확실하면 다음 행동이나 조회에 앞서 먼저 확정한다.
      if (room.retrySave) await this.saveRoom(room, recoveringDeadline);
      try {
        return await action();
      } finally {
        // 거절된 요청도 만료된 방장 인계나 마감된 이전 판의 정산을 진행했을 수 있다.
        await this.saveRoom(room, recoveringDeadline);
      }
    });
    const done = result.then(() => {}, () => {});
    this.operations.set(id, done);
    try {
      return await result;
    } finally {
      if (this.operations.get(id) === done) this.operations.delete(id);
    }
  }

  // 행동·마감·정산은 응답 전에 확정하고, 접속 폴링만으로 같은 상태를 다시 쓰지 않는다.
  private async saveRoom(room: Room, recoveringDeadline = false) {
    if (!this.storage?.enabled) return;
    const state = serializeRoom(room);
    if (room.saved?.state === state && !room.historyToSave?.length) return;
    try {
      const version = await this.storage.save(room.id, room.saved?.version ?? null, state, room.historyToSave, room.lastActivityAt, recoveringDeadline);
      room.saved = { version, state };
    } catch (error) {
      room.retrySave = true;
      if (!(error instanceof RoomStorageConflict) && !(error instanceof ForbiddenException)) throw error;
      let stored;
      try {
        // 새 참가자의 세션 만료나 탈퇴로 갱신된 버전은 미정산 게임의 원래 마감까지 복구해야 한다.
        stored = await this.storage.load(room.id, true);
      } catch (reloadError) {
        this.discardRoom(room);
        this.scheduleTimerRecovery(this.storage);
        throw reloadError;
      }
      // 커밋만 성공하고 응답이 끊어진 재시도면 이미 확정된 같은 결과를 채택한다.
      if (error instanceof ForbiddenException || !stored || stored.state !== state) {
        this.discardRoom(room);
        if (stored) this.cacheRoom(restoreRoom(room.id, stored));
        throw error;
      }
      room.saved = stored;
    }
    room.retrySave = false;
    room.historyToSave = undefined;
  }

  // 서버가 종료되면 방별 게임 타이머도 해제한다.
  async onModuleDestroy() {
    this.stopping = true;
    clearTimeout(this.recoveryTimer);
    clearTimeout(this.cleanupTimer);
    await Promise.all([this.recovering, this.cleaning]);
    for (const room of this.rooms.values()) clearTimeout(room.gameTimer);
    await Promise.all(this.operations.values());
  }

  // 방과 첫 참가자를 함께 등록하고 방장 권한은 서버에서 부여한다.
  async create(session: string, input: unknown, authorization?: string) {
    const nickname = parseNickname(input);
    const host = createMembership(nickname);
    const room: Room = {
      id: randomUUID(), lastActivityAt: Date.now(), phase: "waiting", participantsBySession: new Map([[session, host]]), host, hostReconnectUntil: 0,
      matchNumber: 1, matchGameId: null, pendingGame: null, matchHistory: [],
      targetScore: 3, finalWinnerIds: [], game: null, gameRevision: 0, previousResult: null,
      liarWordPool: new LiarWordPool(), roundAccounts: new Map(), matchAccounts: new MatchAccounts(),
    };
    const account = await this.updateAccount(host, authorization);
    this.sessions?.requireActiveLocalSession(session);
    this.recordActivity(room);
    const result = this.snapshot(room, host, account);
    await this.saveRoom(room);
    this.rooms.set(room.id, room);
    return result;
  }

  // 인증 중에는 접속 갱신·퇴장·마감 처리가 같은 방 큐를 쓸 수 있게 한다.
  private async withVerifiedAccount<T>(id: string, prepare: (room: Room) => {
    lookup: Account | Promise<Account>; complete: (account: Account) => T;
  }): Promise<T> {
    const pending = await this.withRoom(id, () => {
      const room = this.findRoom(id);
      const { lookup, complete } = prepare(room);
      // 인증 조회가 없는 게스트 폴링은 한 번의 방 작업으로 끝낸다.
      if (lookup === null) return { done: true as const, response: complete(null) };
      // 첫 DB 커밋이 끝나기 전에 인증 실패가 도착하는 경우에도 같은 요청에서 오류를 전달한다.
      const verified = Promise.resolve(lookup).then(
        account => ({ ok: true as const, account }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      return { done: false as const, room, verified, complete };
    });
    if (pending.done) return pending.response;
    const result = await pending.verified;
    if (!result.ok) throw result.error;
    return this.withRoom(id, () => {
      if (pending.room !== this.findRoom(id)) throw new RoomStorageConflict();
      return pending.complete(result.account);
    });
  }

  // 같은 세션의 입장은 첫 성공 시 정해진 참가자와 닉네임을 유지한다.
  join(id: string, session: string, input: unknown, authorization?: string) {
    return this.withVerifiedAccount(id, room => {
      const nickname = parseNickname(input);
      this.syncGame(room);
      const existing = room.participantsBySession.get(session);
      if (existing) {
        return {
          lookup: this.updateAccount(existing, authorization),
          complete: (account: Account) => {
            const now = Date.now();
            if (!this.refreshPresence(room, now).includes(existing)) existing.joiningUntil = now + presenceTimeoutMs;
            return this.snapshot(room, existing, account);
          },
        };
      }
      const requestNumber = ++this.accountRequestNumber;
      return {
        lookup: authorization ? this.history.identify(authorization) : null,
        complete: (account: Account) => {
          const joined = room.participantsBySession.get(session);
          // 인증이 끝난 순서와 입장 요청 순서가 다를 수 있다. 한 자리에서 가장 최근 요청의 계정만 유지한다.
          if (joined) {
            if (requestNumber > joined.accountRequestNumber) {
              joined.accountRequestNumber = requestNumber;
              joined.account = account;
              joined.accountUnavailable = false;
              joined.checkingAccount = undefined;
            }
            return this.snapshot(room, joined, account);
          }
          this.syncGame(room);
          this.sessions?.requireActiveLocalSession(session);
          const member = createMembership(nickname);
          member.account = account;
          member.accountRequestNumber = requestNumber;
          room.participantsBySession.set(session, member);
          this.recordActivity(room);
          return this.snapshot(room, member, account);
        },
      };
    });
  }

  // 방에 입장한 세션인지 확인한 뒤 현재 목록을 반환한다.
  read(id: string, session?: string, authorization?: string) {
    return this.withVerifiedAccount(id, room => {
      const viewer = this.requireMember(room, session);
      return {
        lookup: authorization ? this.history.identify(authorization) : null,
        complete: account => this.snapshot(room, viewer, account),
      };
    });
  }

  // 목표 점수는 방장이 게임 시작 전에만 바꿀 수 있다.
  setTargetScore(id: string, session: string | undefined, input: unknown) {
    const room = this.findRoom(id);
    const viewer = this.requireMember(room, session);
    this.requireHost(room, viewer);
    if (room.phase !== "waiting") throw new ConflictException("목표 점수는 게임 시작 전에만 바꿀 수 있어요.");
    const settings = isGameInput(input) ? input : {};
    const targetScore = parseTargetScore(settings.targetScore);
    requireCurrentRevision(room.gameRevision, settings.expectedRevision);
    if (room.targetScore !== targetScore) {
      room.targetScore = targetScore;
      if (room.pendingGame) room.pendingGame = { ...room.pendingGame, targetScore };
      room.gameRevision++;
      this.recordActivity(room);
    }
    return this.snapshot(room, viewer);
  }

  // 인원·역할·점수는 시작 시점에 확정하고 선택 단계에서는 다음 게임만 공개한다.
  setGameSelection(id: string, session: string | undefined, input: unknown) {
    const room = this.findRoom(id);
    const viewer = this.requireMember(room, session);
    this.requireHost(room, viewer);
    if (room.phase === "playing" && room.matchGameId !== null) {
      throw new ConflictException("이번 경기가 끝난 뒤 다른 게임을 선택할 수 있어요.");
    }
    if (!isGameInput(input) || !isGameId(input.gameId)) {
      throw new BadRequestException("지원하는 게임을 선택해 주세요.");
    }
    requireCurrentRevision(room.gameRevision, input.expectedRevision);
    const targetScore = room.phase === "finished" ? parseTargetScore(input.targetScore) : room.targetScore;
    if (room.pendingGame?.gameId !== input.gameId || room.pendingGame.targetScore !== targetScore) {
      room.pendingGame = { gameId: input.gameId, targetScore };
      room.gameRevision++;
      this.recordActivity(room);
    }
    return this.snapshot(room, viewer);
  }

  // 방장이 이미 시작한 방에 요청을 재시도하면 종료 여부를 포함한 현재 상태를 반환한다.
  start(id: string, session?: string, expectedRevision?: unknown, authorization?: string) {
    return this.withVerifiedAccount(id, room => {
      const viewer = this.requireMember(room, session);
      this.requireHost(room, viewer);
      return {
        lookup: this.updateAccount(viewer, authorization),
        complete: account => {
          this.requireHost(room, viewer);
          if (room.phase === "waiting") {
            if (expectedRevision !== undefined) requireCurrentRevision(room.gameRevision, expectedRevision);
            room.phase = "playing";
            this.recordActivity(room);
          }
          return this.snapshot(room, viewer, account);
        },
      };
    });
  }

  // 방장이 확인한 상태가 아직 유효할 때 현재 접속 중인 참가자들로 새 판을 연다.
  selectGame(id: string, session: string | undefined, input: unknown, authorization?: string) {
    return this.withVerifiedAccount(id, room => {
      const viewer = this.requireMember(room, session);
      return {
        lookup: this.waitForRoundAccounts(room, viewer, authorization),
        complete: account => {
          this.syncGame(room);
          const members = this.requireHost(room, viewer);
          if (room.phase === "finished" || (room.phase === "waiting" && !room.pendingGame) ||
              (room.game && room.game.stage !== "result")) {
            throw new ConflictException("현재 방 상태에서는 새 판을 시작할 수 없어요.");
          }
          const { game, accounts } = this.prepareRound(room, members, input);
          room.phase = "playing";
          this.openRound(room, game, accounts);
          return this.snapshot(room, viewer, account);
        },
      };
    });
  }

  // 종료 상태에서 새 경기의 첫 판을 준비할 수 있을 때만 이번 경기 점수와 목표를 바꾼다.
  startMatch(id: string, session: string | undefined, input: unknown, authorization?: string) {
    return this.withVerifiedAccount(id, room => {
      const viewer = this.requireMember(room, session);
      return {
        lookup: this.waitForRoundAccounts(room, viewer, authorization),
        complete: account => {
          this.syncGame(room);
          const members = this.requireHost(room, viewer);
          if (room.phase !== "finished") throw new ConflictException("이번 경기가 끝난 뒤 새 게임을 시작할 수 있어요.");
          const targetScore = parseTargetScore(isGameInput(input) ? input.targetScore : undefined);
          const { game, accounts } = this.prepareRound(room, members, input);

          for (const member of room.participantsBySession.values()) member.matchScore = 0;
          room.phase = "playing";
          room.matchNumber++;
          room.targetScore = targetScore;
          room.finalWinnerIds = [];
          room.matchAccounts = new MatchAccounts();
          this.openRound(room, game, accounts);
          return this.snapshot(room, viewer, account);
        },
      };
    });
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
      this.requireHost(room, viewer);
      if (game.stage === "result") throw new ConflictException("이미 끝난 판이에요.");
      if ("canCancel" in game && !game.canCancel) throw new ConflictException("마지막 선택이 마감되어 결과를 집계하고 있어요.");
      clearTimeout(room.gameTimer);
      room.gameTimer = undefined;
      room.game = null;
    } else {
      if (game.kind !== "liar" && !isPresent(viewer, Date.now())) {
        throw new ForbiddenException("방에 다시 접속한 뒤 참여해 주세요.");
      }
      const deadline = "nextDeadline" in game ? game.nextDeadline : null;
      if (game.act(viewer.participant.id, input) === false) return this.snapshot(room, viewer);
      // 전원 제출로 마감 시각이 앞당겨지면 첫 공개부터 새 시각에 맞춰 진행한다.
      if ("nextDeadline" in game && game.nextDeadline !== deadline) this.scheduleGame(room, game);
    }
    room.gameRevision++;
    this.recordActivity(room);
    return this.snapshot(room, viewer);
  }

  // 현재 문서의 접속만 갱신하고 최근에 닫힌 문서의 지연 요청은 무시한다.
  heartbeat(id: string, session: string | undefined, input: unknown, authorization?: string) {
    return this.withVerifiedAccount(id, room => {
      const viewer = this.requireMember(room, session);
      const connectionId = parseConnectionId(input);
      const now = Date.now();
      // 복귀로 접속 기한을 연장하기 전에 이미 만료된 방장 권한을 먼저 인계한다.
      this.refreshPresence(room, now);
      const closed = viewer.connections.get(connectionId)?.closed;
      if (!closed) {
        viewer.joiningUntil = 0;
        viewer.connections.set(connectionId, { closed: false, expiresAt: now + presenceTimeoutMs });
      }
      return {
        lookup: closed ? null : this.updateAccount(viewer, authorization),
        complete: account => this.snapshot(room, viewer, account),
      };
    });
  }

  // 페이지 종료 알림은 그 문서만 닫고 같은 세션의 다른 탭과 참가자 신원은 유지한다.
  leave(id: string, session: string | undefined, input: unknown) {
    const room = this.findRoom(id);
    const member = this.requireMember(room, session);
    const connectionId = parseConnectionId(input);
    const now = Date.now();
    const wasOnline = this.refreshPresence(room, now).includes(member);
    if (member.connections.get(connectionId)?.closed) return;
    member.joiningUntil = 0;
    member.connections.set(connectionId, { closed: true, expiresAt: now + closedConnectionRetentionMs });
    if (member === room.host && wasOnline && !isPresent(member, now)) {
      room.hostReconnectUntil = now + hostReconnectGraceMs;
    }
  }

  // 현재 방에 등록된 세션만 목록과 접속 상태에 접근할 수 있다.
  private requireMember(room: Room, session?: string) {
    const member = session ? room.participantsBySession.get(session) : undefined;
    if (!member) throw new ForbiddenException("방에 입장해야 참가자를 볼 수 있습니다.");
    this.syncGame(room);
    return member;
  }

  // 현재 API 프로세스가 보관 중인 방을 찾는다.
  private findRoom(id: string) {
    const room = this.rooms.get(id);
    if (room && room.lastActivityAt + roomRetentionMs <= Date.now()) {
      // 만료된 타이머의 정산은 내부 복구 큐에서만 진행하고 외부 요청으로는 되살리지 않는다.
      if (!this.hasPendingDeadline(room)) {
        this.discardRoom(room);
      }
      throw new NotFoundException("방이 만료되었습니다.");
    }
    if (!room) throw new NotFoundException("방을 찾을 수 없습니다. 초대 링크를 확인해 주세요.");
    return room;
  }

  // 입장 순서대로 접속자를 확인해 방장이 떠났으면 가장 먼저 입장한 접속자에게 인계한다.
  private refreshPresence(room: Room, now = Date.now()) {
    const online = [...room.participantsBySession.values()]
      .filter((member) => isPresent(member, now));
    if (room.host && online.includes(room.host)) {
      room.hostReconnectUntil = 0;
    } else if (room.hostReconnectUntil <= now && room.host !== online[0]) {
      room.host = online[0];
      room.hostReconnectUntil = 0;
      room.gameRevision++;
    }
    return online;
  }

  // 재접속 유예 중에는 자리를 보존하되 접속이 끊긴 세션의 방장 동작은 거절한다.
  private requireHost(room: Room, viewer: Membership) {
    const online = this.refreshPresence(room);
    if (room.host !== viewer || !online.includes(viewer)) {
      throw new ForbiddenException("현재 접속 중인 방장만 이 작업을 할 수 있어요.");
    }
    return online;
  }

  // 로그아웃 이후 늦게 도착한 검증 결과가 이전 계정을 복원하지 않게 한다.
  private updateAccount(member: Membership, authorization?: string) {
    member.accountRequestNumber = ++this.accountRequestNumber;
    member.account = null;
    member.checkingAccount = undefined;
    member.accountUnavailable = false;
    if (!authorization) return null;
    const lookup = this.history.identify(authorization)
      .then(account => {
        if (member.checkingAccount === lookup) member.account = account;
        return account;
      })
      .catch(error => {
        if (member.checkingAccount === lookup) member.accountUnavailable = true;
        throw error;
      })
      .finally(() => {
        if (member.checkingAccount === lookup) member.checkingAccount = undefined;
      });
    member.checkingAccount = lookup;
    return lookup;
  }

  // 판 시작 직전에 접속해 계정 확인 중인 사람의 전적까지 같은 시점에 고정한다.
  private async waitForRoundAccounts(room: Room, viewer: Membership, authorization?: string) {
    const members = this.requireHost(room, viewer);
    const hostUpdate = this.updateAccount(viewer, authorization);
    const [account] = await Promise.all([hostUpdate, ...members.map(member => member.checkingAccount)]);
    return account;
  }

  // 첫 판과 후속 판의 입력·접속 조건을 공통으로 검사하고 공개 가능한 참가자 정보만 게임에 전달한다.
  private prepareRound(room: Room, members: Membership[], input: unknown) {
    if (!isGameInput(input) || !isGameId(input.gameId)) {
      throw new BadRequestException("지원하는 게임을 선택해 주세요.");
    }
    requireCurrentRevision(room.gameRevision, input.expectedRevision);
    if (room.pendingGame && (room.pendingGame.gameId !== input.gameId ||
        (room.phase === "finished" && room.pendingGame.targetScore !== input.targetScore))) {
      throw new ConflictException("참가자에게 공유한 게임과 목표 점수를 확인해 주세요.");
    }
    if (room.phase === "playing" && room.matchGameId !== null && room.matchGameId !== input.gameId) {
      throw new ConflictException("이번 경기에서 선택한 게임으로 다음 판을 시작해 주세요.");
    }
    const players = members.map(({ participant: { id, nickname } }) => ({ id, nickname }));
    const { name, minPlayers } = gameRequirements[input.gameId];
    if (players.length < minPlayers || players.length > maxRoundPlayers) {
      throw new ConflictException(`${name} 게임을 시작하려면 방장을 포함해 ${minPlayers}~${maxRoundPlayers}명이 접속해야 해요.`);
    }
    if (members.some(member => member.checkingAccount || member.accountUnavailable)) {
      throw new ConflictException("참가자의 로그인 상태를 확인하고 있어요. 잠시 후 다시 시작해 주세요.");
    }
    const now = Date.now();
    const accounts = new Map(members.map(({ participant, account }) =>
      [participant.id, account && account.expiresAt > now ? account.userId : null]));
    switch (input.gameId) {
      case "one-more-card": return { game: new OneMoreCardGame(players), accounts };
      case "baskin-31": return { game: new Baskin31Game(players), accounts };
      case "nunchi-number": return { game: new NunchiNumberGame(players), accounts };
      case "oddbid": return { game: new OddBidGame(players), accounts };
      case "liar": return { game: new LiarGame(players, room.liarWordPool.draw()), accounts };
    }
  }

  // 판의 시작 명단과 게임을 함께 고정하고 첫 마감을 예약한다.
  private openRound(room: Room, game: RoomGame, accounts: Map<string, string | null>) {
    clearTimeout(room.gameTimer);
    room.gameTimer = undefined;
    room.game = game;
    room.pendingGame = null;
    room.roundAccounts = accounts;
    room.matchGameId = game.kind;
    room.gameRevision++;
    this.recordActivity(room);
    if ("nextDeadline" in game) this.scheduleGame(room, game);
  }

  // 폴링이 없어도 게임을 진행하고, 로컬 전적 대기열 기록이 실패하면 같은 결과를 재시도한다.
  private scheduleGame(room: Room, game: TimedGame, retryDelay = 0) {
    clearTimeout(room.gameTimer);
    if (this.stopping) return;
    const deadline = game.nextDeadline;
    if (deadline === null && room.previousResult?.roundId === game.roundId && !room.retrySave) return;
    const delay = Math.max(retryDelay, deadline === null ? 5_000 : deadline - Date.now());
    room.gameTimer = setTimeout(() => {
      room.gameTimer = undefined;
      if (room.game !== game) return;
      if (this.storage?.enabled) {
        void this.withRoom(room.id, () => {
          if (this.rooms.get(room.id) === room && room.game === game) this.syncGame(room);
        }, true).then(() => {
          if (this.rooms.get(room.id) === room && room.game === game) this.scheduleGame(room, game);
        }, () => {
          this.logger.warn("게임 결과 저장을 다시 시도합니다.");
          if (this.rooms.get(room.id) === room && room.game === game) this.scheduleGame(room, game, 5_000);
        });
        return;
      }
      try {
        this.syncGame(room);
      } catch {
        this.logger.warn("게임 결과를 정산할 수 없어 다시 시도합니다.");
      }
      this.scheduleGame(room, game);
    }, delay).unref();
  }

  // 타이머가 지연된 사이 도착한 행동도 서버 마감 시각에 맞춰 처리한다.
  private syncGame(room: Room) {
    const game = room.game;
    if (game && "advance" in game && game.advance(Date.now())) room.gameRevision++;
    if (game?.stage === "result" && room.previousResult?.roundId !== game.roundId) {
      this.settleRound(room, game);
    }
  }

  // 마지막으로 정산한 판의 ID와 점수를 함께 갱신해 재시도에도 같은 결과를 유지한다.
  private settleRound(room: Room, game: RoomGame) {
    const completed = game.completedRound;
    if (!completed || room.previousResult?.roundId === completed.result.roundId) return;
    const members = [...room.participantsBySession.values()];
    const scores = members.map(({ participant, matchScore, totalScore }) => ({ participant, matchScore, totalScore }));
    const finalWinnerIds = applyRoundPoints(scores, completed.pointsByParticipantId, room.targetScore);
    room.matchAccounts.includeCompletedRound(room.roundAccounts);
    if (finalWinnerIds.length > 0) {
      const finishedMatch: CompletedMatch = {
        matchNumber: room.matchNumber, gameId: game.kind, targetScore: room.targetScore,
        winnerIds: finalWinnerIds, leaderboard: rankMembers(scores, "matchScore"),
      };
      const rows = room.matchAccounts.results(
        { roomId: room.id, matchNumber: room.matchNumber, gameId: game.kind, finishedAt: completed.finishedAt },
        finishedMatch.leaderboard, finalWinnerIds,
      );
      if (rows.length) {
        if (this.storage?.enabled) room.historyToSave = rows;
        else this.history.enqueue(rows);
      }
      room.finalWinnerIds = finalWinnerIds;
      room.phase = "finished";
      room.matchHistory = [...room.matchHistory, finishedMatch];
    }
    for (const [index, member] of members.entries()) {
      member.matchScore = scores[index].matchScore;
      member.totalScore = scores[index].totalScore;
    }
    this.recordActivity(room, Date.parse(completed.finishedAt));
    room.previousResult = completed.result;
  }

  // 응답은 요청자의 세션에 맞춰 구성하고 라운드 내부의 전체 역할·투표 정보는 보관한다.
  private snapshot(room: Room, viewer: Membership, account?: Account) {
    this.syncGame(room);
    const viewerId = viewer.participant.id;
    const matchLeaderboard = rankMembers(room.participantsBySession.values(), "matchScore");
    const historyNotice = account && account.expiresAt > Date.now()
      ? room.matchAccounts.notice(viewerId, account.userId, matchLeaderboard,
        room.phase === "finished" && this.history.pending(room.id, room.matchNumber))
      : null;
    return {
      roomId: room.id, phase: room.phase, viewerId, historyNotice,
      participants: this.refreshPresence(room).map(member => ({ ...member.participant, isHost: member === room.host })),
      targetScore: room.targetScore, finalWinnerIds: room.finalWinnerIds,
      matchNumber: room.matchNumber, matchGameId: room.matchGameId, pendingGame: room.pendingGame, matchHistory: room.matchHistory,
      matchLeaderboard,
      leaderboard: rankMembers(room.participantsBySession.values(), "totalScore"),
      gameRevision: room.gameRevision, game: room.game?.snapshot(viewerId) ?? null, previousResult: room.previousResult,
    };
  }
}
