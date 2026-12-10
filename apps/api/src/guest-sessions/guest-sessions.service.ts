import { randomBytes } from "node:crypto";
import { ForbiddenException, Injectable } from "@nestjs/common";

const cookiePrefix = "nrc_guest=";

@Injectable()
export class GuestSessionsService {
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

  // 서버에 새 세션을 등록하고 응답에 사용할 세션 쿠키를 만든다.
  issueCookie() {
    const token = randomBytes(32).toString("base64url");
    this.tokens.add(token);
    return `${cookiePrefix}${token}; Path=/; HttpOnly; SameSite=Lax`;
  }
}
