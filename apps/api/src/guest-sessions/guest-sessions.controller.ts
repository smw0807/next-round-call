import type { ServerResponse } from "node:http";
import { Controller, ForbiddenException, Header, Headers, HttpCode, Post, Res } from "@nestjs/common";
import { GuestSessionsService } from "./guest-sessions.service.js";

@Controller("guest-session")
export class GuestSessionController {
  constructor(private readonly sessions: GuestSessionsService) {}

  // 입장 요청을 보내기 전에 세션을 확정해 요청 재시도 시에도 같은 쿠키를 사용한다.
  @Post()
  @HttpCode(204)
  @Header("Cache-Control", "private, no-store")
  async ensureSession(
    @Headers("cookie") cookies: string | undefined,
    @Headers("sec-fetch-site") requestSite: string | undefined,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    // 외부 사이트의 폼 전송이 현재 브라우저의 게스트 쿠키를 교체하지 못하게 한다.
    if (requestSite === "cross-site") {
      throw new ForbiddenException("대기실에서 게스트 세션을 시작해 주세요.");
    }
    if (!await this.sessions.find(cookies)) {
      response.setHeader("Set-Cookie", await this.sessions.issueCookie());
    }
  }
}
