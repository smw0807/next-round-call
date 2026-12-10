import { Module } from "@nestjs/common";
import { GuestSessionController, GuestSessions } from "./guest-sessions.js";
import { HealthController } from "./health.controller.js";
import { RoomsController } from "./rooms.controller.js";
import { RoomsService } from "./rooms.service.js";

@Module({
  controllers: [HealthController, GuestSessionController, RoomsController],
  providers: [GuestSessions, RoomsService],
})
export class AppModule {}
