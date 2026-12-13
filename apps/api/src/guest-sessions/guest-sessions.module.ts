import { Module } from "@nestjs/common";
import { RoomStorageModule } from "../room-storage/room-storage.module.js";
import { GuestSessionController } from "./guest-sessions.controller.js";
import { GuestSessionsService } from "./guest-sessions.service.js";

@Module({
  imports: [RoomStorageModule],
  controllers: [GuestSessionController],
  providers: [GuestSessionsService],
  exports: [GuestSessionsService],
})
export class GuestSessionsModule {}
