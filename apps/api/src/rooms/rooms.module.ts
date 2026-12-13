import { Module } from "@nestjs/common";
import { AccountHistoryModule } from "../account-history/account-history.module.js";
import { GuestSessionsModule } from "../guest-sessions/guest-sessions.module.js";
import { RoomStorageModule } from "../room-storage/room-storage.module.js";
import { RoomsController } from "./rooms.controller.js";
import { RoomsService } from "./rooms.service.js";

@Module({
  imports: [GuestSessionsModule, AccountHistoryModule, RoomStorageModule],
  controllers: [RoomsController],
  providers: [RoomsService],
})
export class RoomsModule {}
