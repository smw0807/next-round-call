const lockName = "next-round-call-guest-session";

/**
 * 세션 발급용 DB를 열어 이 탭이 직접 업그레이드했는지 확인한다.
 * @example const result = await openLockDatabase(2)
 */
const openLockDatabase = (version?: number): Promise<{ db: IDBDatabase; upgraded: boolean }> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(lockName, version);
    let upgraded = false;
    request.onupgradeneeded = () => { upgraded = true; };
    request.onsuccess = () => resolve({ db: request.result, upgraded });
    request.onerror = () => reject(request.error);
  });

/**
 * 다른 탭의 쿠키 발급이 끝날 때까지 기다렸다가 다음 DB 버전의 연결을 확보한다.
 * @example const lock = await acquireSessionLock(); try { await issueCookie(); } finally { lock.close(); }
 */
const acquireSessionLock = async (): Promise<IDBDatabase> => {
  let version: number | undefined;
  while (true) {
    try {
      // 이 DB에는 데이터를 쓰지 않는다. 연결이 열린 동안 다음 업그레이드는 대기한다.
      const { db, upgraded } = await openLockDatabase(version);
      if (upgraded) return db;
      // 같은 버전을 여러 탭이 요청해도 실제로 업그레이드한 한 탭만 발급한다.
      version = db.version + 1;
      db.close();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "VersionError")) {
        throw new Error("게스트 세션을 시작하려면 브라우저의 사이트 데이터 저장을 허용해 주세요.");
      }
      // 오래 멈췄던 탭의 요청이 현재 버전보다 뒤처지면 최신 버전부터 다시 시작한다.
      version = undefined;
    }
  }
};

/**
 * 같은 출처의 탭 사이에서 서버가 게스트 쿠키를 설정하는 요청을 한 번에 하나씩 실행한다.
 * @example await withGuestSessionLock(() => fetch("/api/guest-session", { method: "POST" }))
 */
export const withGuestSessionLock = async (ensureSession: () => Promise<unknown>) => {
  if (navigator.locks) {
    await navigator.locks.request(lockName, ensureSession);
    return;
  }
  const lock = await acquireSessionLock();
  try {
    await ensureSession();
  } finally {
    lock.close();
  }
};
