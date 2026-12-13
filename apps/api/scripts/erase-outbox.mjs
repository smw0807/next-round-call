import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";

// 운영자가 본인 확인 후 접수한 삭제 요청을 오프라인 전적 대기열에도 반영한다.
const [file, accountId, through] = process.argv.slice(2);
const utcInstant = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/;
const cutoff = through === "all" ? Infinity : Date.parse(through);
if (!file || !existsSync(file) || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(accountId ?? "") ||
    (through !== "all" && (!utcInstant.test(through ?? "") || !Number.isFinite(cutoff)))) {
  throw new Error("기존 대기열 파일, 확인한 계정 UUID, 삭제 기준 UTC 시각 또는 all을 지정하세요.");
}

const db = new DatabaseSync(file);
try {
  db.exec("PRAGMA secure_delete = ON; BEGIN IMMEDIATE");
  const eraseBatch = db.prepare("DELETE FROM pending_matches WHERE rowid = ?");
  const updateBatch = db.prepare("UPDATE pending_matches SET payload = ? WHERE rowid = ?");
  // 같은 경기의 다른 계정과 기준 시각 이후의 전적은 보존한다.
  const batches = db.prepare(`SELECT rowid, payload FROM pending_matches
    WHERE EXISTS (SELECT 1 FROM json_each(payload) WHERE json_extract(value, '$.user_id') = ?)`);
  const owner = accountId.toLowerCase();
  for (const row of batches.all(owner)) {
    const remaining = JSON.parse(row.payload).filter(entry => {
      if (entry.user_id !== owner) return true;
      const finishedAt = Date.parse(entry.finished_at);
      if (!Number.isFinite(finishedAt)) throw new Error("대기 중인 경기의 종료 시각을 확인해 주세요.");
      return finishedAt > cutoff;
    });
    if (remaining.length) updateBatch.run(JSON.stringify(remaining), row.rowid);
    else eraseBatch.run(row.rowid);
  }
  db.exec("COMMIT");
} finally {
  db.close();
}
