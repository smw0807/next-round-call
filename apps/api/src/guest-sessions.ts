import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import {
  Controller, ForbiddenException, Header, Headers, HttpCode, Injectable, Post, Res,
} from "@nestjs/common";

const cookiePrefix = "nrc_guest=";

@Injectable()
export class GuestSessions {
  private readonly tokens = new Set<string>();

  // 쿠키에서 이 서버가 발급한 게스트 세션을 식별한다.
  find(cookieHeader?: string) {
    const cookie = cookieHeader?.split(";").map((entry) => entry.trim())
      .find((entry) => entry.startsWith(cookiePrefix));
    const token = cookie?.slice(cookiePrefix.length);
    return token && this.tokens.has(token) ? token : undefined;
  }

  // 세션 쿠키가 저장된 브라우저만 방을 만들거나 입장할 수 있다.
  require(cookieHeader?: string) {
    const token = this.find(cookieHeader);
    if (!token) throw new ForbiddenException("게스트 세션을 확인할 수 없습니다.");
    return token;
  }

  // 공개 참가자 ID와 별개인 세션 토큰을 생성해 서버에 보관한다.
  issue() {
    const token = randomBytes(32).toString("base64url");
    this.tokens.add(token);
    return token;
  }
}

@Controller("guest-session")
export class GuestSessionController {
  constructor(private readonly sessions: GuestSessions) {}

  // 입장 요청을 보내기 전에 세션을 확정해 요청 재시도 시에도 같은 쿠키를 사용한다.
  @Post()
  @HttpCode(204)
  @Header("Cache-Control", "private, no-store")
  ensureSession(
    @Headers("cookie") cookies: string | undefined,
    @Headers("sec-fetch-site") requestSite: string | undefined,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    // 외부 사이트의 폼 전송이 현재 브라우저의 게스트 쿠키를 교체하지 못하게 한다.
    if (requestSite === "cross-site") {
      throw new ForbiddenException("대기실에서 게스트 세션을 시작해 주세요.");
    }
    if (!this.sessions.find(cookies)) {
      response.setHeader("Set-Cookie", `${cookiePrefix}${this.sessions.issue()}; Path=/; HttpOnly; SameSite=Lax`);
    }
  }
}
