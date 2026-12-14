import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { baseUrl } from "./room-client.mjs";

// 프록시가 전달하는 Host로 요청하고 리다이렉션을 따르기 전의 응답을 받는다.
const requestSite = async (path, method = "GET", host = "next-round-call.com") => {
  const req = request(baseUrl + path, { method, headers: { host } });
  req.end();
  const [response] = await once(req, "response");
  response.resume();
  return response;
};

test("www 없는 도메인의 루트는 쿼리를 유지해 웹으로 영구 이동한다", async () => {
  for (const method of ["GET", "HEAD"]) {
    for (const path of ["/", "/?tag=a%2Fb&tag=c"]) {
      const response = await requestSite(path, method);
      assert.equal(response.statusCode, 308);
      assert.equal(response.headers.location, "https://www.next-round-call.com" + path);
    }
  }
});

test("기본 도메인의 ads.txt 요청은 웹의 고정된 파일 주소로 영구 이동한다", async () => {
  for (const method of ["GET", "HEAD"]) {
    const response = await requestSite("/ads.txt", method);
    assert.equal(response.statusCode, 301);
    assert.equal(response.headers.location, "https://www.next-round-call.com/ads.txt");
  }
});

test("기존 API 경로와 다른 호스트에는 웹 리다이렉션을 적용하지 않는다", async () => {
  const health = await requestSite("/health");
  assert.equal(health.statusCode, 200);
  assert.equal(health.headers.location, undefined);
  for (const response of [
    await requestSite("/unknown"),
    await requestSite("/", "POST"),
    await requestSite("/", "GET", "www.next-round-call.com"),
    await requestSite("/", "GET", "localhost"),
    await requestSite("/ads.txt", "POST"),
    await requestSite("/ads.txt", "GET", "www.next-round-call.com"),
  ]) {
    assert.equal(response.statusCode, 404);
    assert.equal(response.headers.location, undefined);
  }
});
