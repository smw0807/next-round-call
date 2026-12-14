import type { IncomingMessage } from "node:http";
import { Controller, Get, HttpStatus, Redirect, Req } from "@nestjs/common";

const webHome = "https://www.next-round-call.com/";

@Controller({ host: "next-round-call.com" })
export class SiteRedirectController {
  // 대표 도메인의 루트로 들어온 방문자를 쿼리 문자열과 함께 웹으로 보낸다.
  @Get()
  @Redirect(webHome, HttpStatus.PERMANENT_REDIRECT)
  redirectToWeb(@Req() request: IncomingMessage) {
    const { search } = new URL(request.url ?? "/", webHome);
    return { url: webHome + search };
  }
}
