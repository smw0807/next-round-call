import assert from "node:assert/strict";
import { test } from "node:test";
import { historyDatabaseUrl } from "../dist/account-history/history-database-url.js";
import { MatchHistoryRepository } from "../dist/account-history/match-history.repository.js";

test("호스팅 DB 주소는 TLS 서버 검증을 강제하고 CA 경로와 다른 연결 옵션을 유지한다", () => {
  for (const options of ["", "?sslmode=disable", "?ssl=0&sslmode=no-verify", "?uselibpqcompat=true&sslmode=require"]) {
    const url = new URL(historyDatabaseUrl("postgresql://db.example.test:5432/postgres" + options));
    assert.equal(url.searchParams.get("sslmode"), "verify-full");
    assert.equal(url.searchParams.has("ssl"), false);
  }
  const url = new URL(historyDatabaseUrl(
    "postgresql://localhost/postgres?host=db.example.test&sslrootcert=%2Fcert%20dir%2Fca.crt&application_name=test",
  ));
  assert.equal(url.searchParams.get("sslmode"), "verify-full");
  assert.equal(url.searchParams.get("sslrootcert"), "/cert dir/ca.crt");
  assert.equal(url.searchParams.get("application_name"), "test");
});

test("루프백 주소는 로컬 Supabase의 SSL 설정을 그대로 사용한다", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    const local = "postgresql://" + host + ":54322/postgres?sslmode=disable";
    assert.equal(historyDatabaseUrl(local), local);
  }
});

test("잘못된 DB 주소는 전적 요청에서만 실패하고 오류에 원본 주소를 노출하지 않는다", async () => {
  const repository = new MatchHistoryRepository("invalid fixture");
  await assert.rejects(repository.recordMatch("[]"), { message: "개인 전적 데이터베이스 주소를 확인해 주세요." });
  await repository.close();
});
