import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("오프라인 전적 삭제는 해당 계정의 기준 시각 이전 결과에만 적용하고 탈퇴 시 전부 정리한다", t => {
  const folder = mkdtempSync(join(tmpdir(), "retention-outbox-"));
  const file = join(folder, "outbox.sqlite");
  const db = new DatabaseSync(file);
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });
  db.exec("CREATE TABLE pending_matches (payload TEXT NOT NULL)");
  const owner = randomUUID(), other = randomUUID();
  const userRow = { user_id: owner, finished_at: "2026-12-01T00:00:00.000Z" };
  const future = { ...userRow, finished_at: "2026-12-02T00:00:00.000Z" };
  const retained = { ...userRow, user_id: other };
  for (const batch of [[userRow, retained], [future], [userRow]]) {
    db.prepare("INSERT INTO pending_matches VALUES (?)").run(JSON.stringify(batch));
  }
  const run = cutoff => execFileSync(process.execPath, [
    fileURLToPath(new URL("../scripts/erase-outbox.mjs", import.meta.url)), file, owner, cutoff,
  ]);
  const read = () => db.prepare("SELECT payload FROM pending_matches ORDER BY rowid").all().map(row => JSON.parse(row.payload));
  run(userRow.finished_at);
  assert.deepEqual(read(), [[retained], [future]]);
  run("all");
  run("all");
  assert.deepEqual(read(), [[retained]]);
});
