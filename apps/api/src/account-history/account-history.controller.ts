import { Body, Controller, Delete, Get, Header, Headers, HttpCode, UnsupportedMediaTypeException } from "@nestjs/common";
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

  // 현재 로그인한 계정의 영구 삭제 요청을 받는다.
  @Delete("account")
  @HttpCode(204)
  @Header("Cache-Control", "private, no-store")
  withdraw(
    @Headers("authorization") authorization: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body() input: unknown,
  ) {
    if (contentType?.split(";")[0].trim().toLowerCase() !== "application/json") {
      throw new UnsupportedMediaTypeException("탈퇴 요청은 JSON으로 보내 주세요.");
    }
    return this.history.withdrawAccount(authorization, input);
  }
}
