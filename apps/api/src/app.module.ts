import { Module } from "@nestjs/common";
import { HealthModule } from "./health/health.module.js";
import { RoomsModule } from "./rooms/rooms.module.js";

@Module({
  imports: [HealthModule, RoomsModule],
})
export class AppModule {}
