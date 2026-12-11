import { isIPv4 } from "node:net";

/**
 * 원격 Postgres는 서버 이름과 인증서를 검증하고, 로컬 Supabase는 기존 연결 옵션을 사용한다.
 * @example historyDatabaseUrl("postgresql://localhost:54322/postgres")
 */
export const historyDatabaseUrl = (connectionString: string): string => {
  if (!URL.canParse(connectionString)) throw new Error("개인 전적 데이터베이스 주소를 확인해 주세요.");
  const url = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname) {
    throw new Error("개인 전적 데이터베이스 주소를 확인해 주세요.");
  }

  // pg는 host 쿼리 매개변수가 있으면 연결 주소의 호스트보다 먼저 사용한다.
  const host = (url.searchParams.getAll("host").at(-1) || url.hostname).toLowerCase();
  if (host === "localhost" || host === "[::1]" || host === "::1" || (isIPv4(host) && host.startsWith("127."))) {
    return connectionString;
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    throw new Error("원격 개인 전적 데이터베이스의 TLS 인증서 검증이 필요합니다.");
  }
  // sslrootcert와 클라이언트 인증서 경로는 pg가 그대로 해석한다.
  url.searchParams.delete("ssl");
  url.searchParams.set("sslmode", "verify-full");
  return url.toString();
};
