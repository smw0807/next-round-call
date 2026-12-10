import { Controller, Get } from "@nestjs/common";

@Controller("health")
export class HealthController {
  // API 서버가 요청을 받을 수 있는 상태인지 응답한다.
  @Get()
  getHealth() {
    return { status: "ok" };
  }
}
