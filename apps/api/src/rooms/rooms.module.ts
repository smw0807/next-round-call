import { Module } from "@nestjs/common";
import { GuestSessionsModule } from "../guest-sessions/guest-sessions.module.js";
import { RoomsController } from "./rooms.controller.js";
import { RoomsService } from "./rooms.service.js";

@Module({
  imports: [GuestSessionsModule],
  controllers: [RoomsController],
  providers: [RoomsService],
})
export class RoomsModule {}
