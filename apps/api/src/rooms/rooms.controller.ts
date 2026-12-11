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
  create(
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Body("nickname") nickname: unknown,
  ) {
    return this.rooms.create(this.sessions.require(cookies), nickname, authorization);
  }

  // 초대받은 게스트를 기존 세션으로 입장시킨다.
  @Post(":roomId/join")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  join(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Body("nickname") nickname: unknown,
  ) {
    return this.rooms.join(roomId, this.sessions.require(cookies), nickname, authorization);
  }

  // 참가자 본인의 세션 쿠키로 방 상태를 조회한다.
  @Get(":roomId")
  @Header("Cache-Control", "private, no-store")
  read(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.rooms.read(roomId, this.sessions.find(cookies), authorization);
  }

  // 방장이 대기실에서 정한 목표 점수를 저장한다.
  @Post(":roomId/target-score")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  setTargetScore(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body() input: unknown,
  ) {
    requireJson(contentType);
    return this.rooms.setTargetScore(roomId, this.sessions.find(cookies), input);
  }

  // 요청자의 서버 세션으로 방장 권한을 확인하고 현재 방의 게임을 시작한다.
  @Post(":roomId/start")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  start(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body("expectedRevision") expectedRevision: unknown,
  ) {
    requireJson(contentType);
    return this.rooms.start(roomId, this.sessions.find(cookies), expectedRevision, authorization);
  }

  // 방장이 고른 미니게임을 새 판으로 시작한다.
  @Post(":roomId/games")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  selectGame(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body() input: unknown,
  ) {
    requireJson(contentType);
    return this.rooms.selectGame(roomId, this.sessions.find(cookies), input, authorization);
  }

  // 방장이 종료된 경기의 결과를 보존한 채 같은 방에서 새 경기를 시작한다.
  @Post(":roomId/matches")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  startMatch(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body() input: unknown,
  ) {
    requireJson(contentType);
    return this.rooms.startMatch(roomId, this.sessions.find(cookies), input, authorization);
  }

  // 이 세션의 참가자가 현재 판에서 할 수 있는 행동만 처리한다.
  @Post(":roomId/games/:roundId/actions")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  actInGame(
    @Param("roomId") roomId: string,
    @Param("roundId") roundId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body() input: unknown,
  ) {
    requireJson(contentType);
    return this.rooms.actInGame(roomId, roundId, this.sessions.find(cookies), input);
  }

  // 대기실 하나의 접속을 갱신하고 현재 접속 중인 참가자 목록을 돌려준다.
  @Post(":roomId/presence")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  heartbeat(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Headers("authorization") authorization: string | undefined,
    @Body("connectionId") connectionId: unknown,
  ) {
    return this.rooms.heartbeat(roomId, this.sessions.find(cookies), connectionId, authorization);
  }

  // 종료 알림을 보낸 문서의 접속만 해제한다.
  @Post(":roomId/leave")
  @HttpCode(204)
  @Header("Cache-Control", "private, no-store")
  leave(
    @Param("roomId") roomId: string,
    @Headers("cookie") cookies: string | undefined,
    @Body("connectionId") connectionId: unknown,
  ) {
    this.rooms.leave(roomId, this.sessions.find(cookies), connectionId);
  }
}
