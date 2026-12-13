import { createHash, randomBytes } from "node:crypto";
import { ForbiddenException, Injectable } from "@nestjs/common";
import { RoomStorage } from "../room-storage/room-storage.js";

import { unusedSessionRetentionMs } from "../rooms/room-retention.js";

const cookiePrefix = "nrc_guest=";

/** 쿠키 원본을 방 상태에 전달하지 않도록 서버 내부의 세션 식별자로 바꾼다. @example sessionDigest(token) */
const sessionDigest = (token: string): string => createHash("sha256").update(token).digest("hex");

@Injectable()
export class GuestSessionsService {
  private readonly localExpirations = new Map<string, number>();

  constructor(private readonly storage: RoomStorage) {}

  // 같은 쿠키로 들어간 여러 방 중 마지막으로 만료되는 시각까지 복귀할 수 있다.
  retainLocalMembers(sessions: Iterable<string>, expiresAt: number) {
    if (this.storage.enabled) return;
    for (const digest of sessions) {
      const previous = this.localExpirations.get(digest);
      if (previous !== undefined) this.localExpirations.set(digest, Math.max(previous, expiresAt));
    }
  }

  // 확인 중 만료된 세션으로 새 방을 만들거나 참가자를 등록하지 않는다.
  requireActiveLocalSession(digest: string) {
    if (!this.storage.enabled && (this.localExpirations.get(digest) ?? 0) <= Date.now()) {
      throw new ForbiddenException("게스트 세션을 다시 시작해 주세요.");
    }
  }

  // 요청이 오지 않는 세션도 방 만료 또는 미사용 기한이 지나면 메모리에서 지운다.
  purgeLocalSessions(now: number) {
    for (const [digest, expiresAt] of this.localExpirations) {
      if (expiresAt <= now) this.localExpirations.delete(digest);
    }
  }

  // 서버가 발급한 게스트 쿠키인지 확인하고 방에서 사용할 해시를 반환한다.
  async find(cookieHeader?: string): Promise<string | undefined> {
    const cookie = cookieHeader?.split(";").map((entry) => entry.trim())
      .find((entry) => entry.startsWith(cookiePrefix));
    const token = cookie?.slice(cookiePrefix.length);
    if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return undefined;
    const digest = sessionDigest(token);
    const active = this.storage.enabled
      ? await this.storage.hasSession(digest)
      : (this.localExpirations.get(digest) ?? 0) > Date.now();
    return active ? digest : undefined;
  }

  // 세션 쿠키가 저장된 브라우저만 방을 만들거나 입장할 수 있다.
  async require(cookieHeader?: string) {
    const digest = await this.find(cookieHeader);
    if (!digest) throw new ForbiddenException("게스트 세션을 확인할 수 없습니다.");
    return digest;
  }

  // 서버에 새 세션을 등록하고 응답에 사용할 세션 쿠키를 만든다.
  async issueCookie() {
    const token = randomBytes(32).toString("base64url");
    const digest = sessionDigest(token);
    if (this.storage.enabled) {
      await this.storage.registerSession(digest);
    } else {
      this.localExpirations.set(digest, Date.now() + unusedSessionRetentionMs);
    }
    return `${cookiePrefix}${token}; Path=/; HttpOnly; SameSite=Lax`;
  }
}
