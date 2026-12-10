import "reflect-metadata";
import assert from "node:assert/strict";
import { after, before } from "node:test";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../dist/app.module.js";

let app;
export let baseUrl;

before(async () => {
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  baseUrl = await app.getUrl();
});
after(async () => { await app?.close(); });

/**
 * 지정한 브라우저 쿠키로 테스트용 API에 HTTP 요청을 보낸다.
 * @example request("/rooms", host, { nickname: "방장" })
 */
export const request = (path, cookie, body) => fetch(`${baseUrl}${path}`, {
  method: body === undefined ? "GET" : "POST",
  headers: {
    ...(cookie && { cookie }),
    ...(body !== undefined && { "Content-Type": "application/json" }),
  },
  body: JSON.stringify(body),
});

// 새 게스트 세션을 열고 브라우저가 이후 요청에 보낼 쿠키를 보관한다.
export const startGuest = async () => {
  const response = await request("/guest-session", undefined, {});
  assert.equal(response.status, 204);
  const cookie = response.headers.get("set-cookie");
  assert.ok(cookie?.includes("HttpOnly") && cookie.includes("SameSite=Lax") && cookie.includes("Path=/"));
  return cookie.split(";")[0];
};

// 방을 만들고 방장에게 보인 최초 스냅샷을 읽는다.
export const createRoom = async (cookie) => {
  const response = await request("/rooms", cookie, { nickname: "  방장  " });
  assert.equal(response.status, 201);
  const room = await response.json();
  assert.equal(room.phase, "waiting");
  assert.deepEqual(room.participants, [{ id: room.viewerId, nickname: "방장", isHost: true }]);
  return room;
};
