import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";

// 로컬 API 서버를 시작한다.
const startApi = async () => {
  const app = await NestFactory.create(AppModule);
  const host = process.env.HOST ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? "3001");

  await app.listen(port, host);
};

await startApi();
