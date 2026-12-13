import { Module } from "@nestjs/common";
import { RoomStorage } from "./room-storage.js";

@Module({ providers: [RoomStorage], exports: [RoomStorage] })
export class RoomStorageModule {}
