import { createHash, randomBytes } from "node:crypto";
import { ForbiddenException, Injectable } from "@nestjs/common";
import { RoomStorage } from "../room-storage/room-storage.js";

const cookiePrefix = "nrc_guest=";

/** 쿠키 원본을 방 상태에 전달하지 않도록 서버 내부의 세션 식별자로 바꾼다. @example sessionDigest(token) */
const sessionDigest = (token: string): string => createHash("sha256").update(token).digest("hex");

@Injectable()
export class GuestSessionsService {
  private readonly localSessions = new Set<string>();
  private readonly verifiedUntil = new Map<string, number>();

  constructor(private readonly storage: RoomStorage) {}

  // 짧은 폴링마다 DB를 조회하지 않도록 최근 확인한 세션만 잠시 기억한다.
  private remember(digest: string) {
    if (this.verifiedUntil.size >= 1024) this.verifiedUntil.clear();
    this.verifiedUntil.set(digest, Date.now() + 30_000);
  }

  // 서버가 발급한 게스트 쿠키인지 확인하고 방에서 사용할 해시를 반환한다.
  async find(cookieHeader?: string): Promise<string | undefined> {
    const cookie = cookieHeader?.split(";").map((entry) => entry.trim())
      .find((entry) => entry.startsWith(cookiePrefix));
    const token = cookie?.slice(cookiePrefix.length);
    if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return undefined;
    const digest = sessionDigest(token);
    if (!this.storage.enabled) return this.localSessions.has(digest) ? digest : undefined;
    if ((this.verifiedUntil.get(digest) ?? 0) > Date.now()) return digest;
    if (!await this.storage.hasSession(digest)) return undefined;
    this.remember(digest);
    return digest;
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
      this.remember(digest);
    } else {
      this.localSessions.add(digest);
    }
    return `${cookiePrefix}${token}; Path=/; HttpOnly; SameSite=Lax`;
  }
}
