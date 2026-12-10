import { Module } from "@nestjs/common";
import { GuestSessionController } from "./guest-sessions.controller.js";
import { GuestSessionsService } from "./guest-sessions.service.js";

@Module({
  controllers: [GuestSessionController],
  providers: [GuestSessionsService],
  exports: [GuestSessionsService],
})
export class GuestSessionsModule {}
