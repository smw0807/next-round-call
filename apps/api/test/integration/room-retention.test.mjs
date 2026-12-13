import "reflect-metadata";
import { isLocalEndpoint } from "./local-endpoint.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../dist/generated/prisma/client.js";
import { RoomStorage, RoomStorageConflict } from "../../dist/room-storage/room-storage.js";

// 전역 만료 작업은 다른 방에도 적용되므로 명시적으로 지정한 로컬 검증 DB에서만 실행한다.
test("방 만료가 같은 세션의 다른 방과 개인 전적에 영향을 주지 않고 재시도해도 방이 살아나지 않는다", async t => {
  const url = process.env.ROOM_TEST_DATABASE_URL;
  assert.ok(isLocalEndpoint(url, ["postgres:", "postgresql:"]), "로컬 검증 DB를 지정해 주세요.");
  process.env.DATABASE_URL = url;
  const store = new RoomStorage();
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const [first, second, timed] = ids;
  const digests = Array.from({ length: 4 }, () => randomBytes(32).toString("hex"));
  const [onlyFirst, both, unused, fresh] = digests;
  const userId = randomUUID();
  t.after(async () => {
    try {
      await db.storedRoom.deleteMany({ where: { id: { in: ids } } });
      await db.guestSession.deleteMany({ where: { digest: { in: digests } } });
      await db.$executeRaw`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    } finally {
      await store.onModuleDestroy();
      await db.$disconnect();
    }
  });
  for (const digest of digests) await store.registerSession(digest);
  const firstState = JSON.stringify({ members: [{ session: onlyFirst }, { session: both }] });
  const secondState = JSON.stringify({ members: [{ session: both }] });
  await store.save(first, null, firstState);
  await store.save(second, null, secondState);
  await db.$executeRaw`INSERT INTO auth.users (id) VALUES (${userId}::uuid)`;
  await db.accountMatchResult.create({ data: {
    userId, roomId: first, matchNumber: 1, gameId: "baskin-31", won: true, score: 1, finishedAt: new Date(),
  } });
  await db.$executeRaw`UPDATE public.stored_rooms SET last_activity_at = now() - interval '7 days' WHERE id = ${first}::uuid`;
  await db.$executeRaw`UPDATE public.guest_sessions SET unused_expires_at = now() WHERE digest = ${unused}`;
  assert.equal(await store.load(first), null);
  assert.equal(await store.hasSession(onlyFirst), false);
  assert.equal(await store.hasSession(unused), false);
  assert.equal(await store.hasSession(both), true);
  await assert.rejects(store.save(first, 1, firstState, [], Date.now()), RoomStorageConflict);
  const rejectedJoin = JSON.stringify({ members: [{ session: both }, { session: unused }] });
  await assert.rejects(store.save(second, 1, rejectedJoin), error => error.getStatus() === 403);
  await store.cleanupExpired();
  await store.cleanupExpired();
  assert.equal(await db.storedRoom.count({ where: { id: first } }), 0);
  assert.equal(await db.guestSession.count({ where: { digest: { in: [onlyFirst, unused] } } }), 0);
  assert.equal(await db.accountMatchResult.count({ where: { userId } }), 1);
  assert.equal(await store.hasSession(both), true);
  assert.equal(await store.hasSession(fresh), true);
  assert.equal((await store.load(second)).version, 1);
  await assert.rejects(store.save(first, 1, firstState, [], Date.now()), RoomStorageConflict);
  await db.$executeRaw`UPDATE public.stored_rooms SET last_activity_at = now() - interval '8 days' WHERE id = ${second}::uuid`;
  await store.cleanupExpired();
  assert.equal(await db.guestSession.count({ where: { digest: both } }), 0);

  // 오래 중단된 타이머 방은 사용자에게 닫되 예정된 마감 정산을 한 번 저장할 수 있다.
  const timedState = { format: 2, members: [{ session: fresh }], game: { kind: "oddbid", roundId: "round" } };
  await store.save(timed, null, JSON.stringify(timedState));
  await db.$executeRaw`UPDATE public.stored_rooms SET last_activity_at = now() - interval '8 days' WHERE id = ${timed}::uuid`;
  const expired = await store.load(timed, true);
  assert.equal(await store.load(timed), null);
  await store.cleanupExpired();
  assert.ok((await store.pendingTimedRooms()).includes(timed));
  const finished = JSON.stringify({ ...timedState, previousResult: { roundId: "round" } });
  await assert.rejects(store.save(timed, expired.version, finished), RoomStorageConflict);
  await store.save(timed, expired.version, finished, [], expired.lastActivityAt, true);
  await store.cleanupExpired();
  assert.equal(await store.load(timed, true), null);
  assert.equal(await store.hasSession(fresh), false);
});
