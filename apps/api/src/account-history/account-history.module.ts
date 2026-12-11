import { Module } from "@nestjs/common";
import { AccountHistoryController } from "./account-history.controller.js";
import { AccountHistoryService } from "./account-history.service.js";

@Module({
  controllers: [AccountHistoryController], providers: [AccountHistoryService], exports: [AccountHistoryService],
})
export class AccountHistoryModule {}
