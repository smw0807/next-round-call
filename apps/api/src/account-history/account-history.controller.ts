import { Controller, Get, Header, Headers } from "@nestjs/common";
import { AccountHistoryService } from "./account-history.service.js";

@Controller("me")
export class AccountHistoryController {
  constructor(private readonly history: AccountHistoryService) {}

  // 사용자 입력으로 소유자를 지정할 수 없는 본인 전적 조회다.
  @Get("history")
  @Header("Cache-Control", "private, no-store")
  read(@Headers("authorization") authorization: string | undefined) {
    return this.history.readHistory(authorization);
  }
}
