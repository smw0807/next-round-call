import { Module } from "@nestjs/common";
import { HealthModule } from "./health/health.module.js";
import { RoomsModule } from "./rooms/rooms.module.js";
import { SiteRedirectController } from "./site-redirect.controller.js";

@Module({
  imports: [HealthModule, RoomsModule],
  controllers: [SiteRedirectController],
})
export class AppModule {}
