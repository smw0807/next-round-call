import { Body, Controller, Get, Header, Headers, HttpCode, Param, Post, UnsupportedMediaTypeException } from "@nestjs/common";
import { GuestSessionsService } from "../guest-sessions/guest-sessions.service.js";
import { RoomsService } from "./rooms.service.js";

/**
 * 방의 게임 상태 변경은 다른 출처의 HTML 폼으로 보낼 수 없는 JSON 형식만 받는다.
 * @example requireJson(contentType);
 */
const requireJson = (contentType: string | undefined) => {
  if (contentType?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new UnsupportedMediaTypeException("게임 요청은 JSON으로 보내 주세요.");
  }
};

@Controller("rooms")
export class RoomsController {
  constructor(private readonly rooms: RoomsService, private readonly sessions: GuestSessionsService) {}

  // 현재 게스트가 방장인 방을 만든다.
  @Post()
  @Header("Cache-Control", "private, no-store")
  async create(
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Body("nickname") nickname: unknown,
  ) {
    return this.rooms.create(await this.sessions.require(cookies), nickname, authorization);
  }

  // 초대받은 게스트를 기존 세션으로 입장시킨다.
  @Post(":roomId/join")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  async join(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Body("nickname") nickname: unknown,
  ) {
    const session = await this.sessions.require(cookies);
    return this.rooms.join(roomId, session, nickname, authorization);
  }

  // 참가자 본인의 세션 쿠키로 방 상태를 조회한다.
  @Get(":roomId")
  @Header("Cache-Control", "private, no-store")
  async read(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
  ) {
    const session = await this.sessions.find(cookies);
    return this.rooms.read(roomId, session, authorization);
  }

  // 방장이 대기실에서 정한 목표 점수를 저장한다.
  @Post(":roomId/target-score")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  async setTargetScore(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body() input: unknown,
  ) {
    requireJson(contentType);
    const session = await this.sessions.find(cookies);
    return this.rooms.withRoom(roomId, () => this.rooms.setTargetScore(roomId, session, input));
  }

  // 첫 판을 열기 전에 방장이 선택한 게임을 대기 중인 참가자에게 공유한다.
  @Post(":roomId/game-selection")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  async setGameSelection(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body() input: unknown,
  ) {
    requireJson(contentType);
    const session = await this.sessions.find(cookies);
    return this.rooms.withRoom(roomId, () => this.rooms.setGameSelection(roomId, session, input));
  }

  // 요청자의 서버 세션으로 방장 권한을 확인하고 현재 방의 게임을 시작한다.
  @Post(":roomId/start")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  async start(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body("expectedRevision") expectedRevision: unknown,
  ) {
    requireJson(contentType);
    const session = await this.sessions.find(cookies);
    return this.rooms.start(roomId, session, expectedRevision, authorization);
  }

  // 방장이 고른 미니게임을 새 판으로 시작한다.
  @Post(":roomId/games")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  async selectGame(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body() input: unknown,
  ) {
    requireJson(contentType);
    const session = await this.sessions.find(cookies);
    return this.rooms.selectGame(roomId, session, input, authorization);
  }

  // 방장이 종료된 경기의 결과를 보존한 채 같은 방에서 새 경기를 시작한다.
  @Post(":roomId/matches")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  async startMatch(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body() input: unknown,
  ) {
    requireJson(contentType);
    const session = await this.sessions.find(cookies);
    return this.rooms.startMatch(roomId, session, input, authorization);
  }

  // 이 세션의 참가자가 현재 판에서 할 수 있는 행동만 처리한다.
  @Post(":roomId/games/:roundId/actions")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  async actInGame(
    @Param("roomId") roomId: string,
    @Param("roundId") roundId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body() input: unknown,
  ) {
    requireJson(contentType);
    const session = await this.sessions.find(cookies);
    return this.rooms.withRoom(roomId, () => this.rooms.actInGame(roomId, roundId, session, input));
  }

  // 대기실 하나의 접속을 갱신하고 현재 접속 중인 참가자 목록을 돌려준다.
  @Post(":roomId/presence")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  async heartbeat(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Body("connectionId") connectionId: unknown,
  ) {
    const session = await this.sessions.find(cookies);
    return this.rooms.heartbeat(roomId, session, connectionId, authorization);
  }

  // 종료 알림을 보낸 문서의 접속만 해제한다.
  @Post(":roomId/leave")
  @HttpCode(204)
  @Header("Cache-Control", "private, no-store")
  async leave(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Body("connectionId") connectionId: unknown,
  ) {
    const session = await this.sessions.find(cookies);
    return this.rooms.withRoom(roomId, () => this.rooms.leave(roomId, session, connectionId));
  }
}
