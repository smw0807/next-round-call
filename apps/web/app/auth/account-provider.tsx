"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { authConfigured, getAuthClient, safeReturnPath } from "./client";

type Account = { id: string; email?: string };
const AccountContext = createContext<Account | null | undefined>(undefined);

/**
 * 로그인 복구 중에는 undefined, 게스트면 null, 로그인했으면 현재 계정을 돌려준다.
 * @example const account = useAccount();
 */
export const useAccount = () => useContext(AccountContext);

// 새로고침과 다른 탭의 로그인·로그아웃도 같은 계정 상태로 반영한다.
export const AccountProvider = ({ children }: { children: ReactNode }) => {
  const [account, setAccount] = useState<Account | null>();
  useEffect(() => {
    const client = getAuthClient();
    if (!client) {
      setAccount(null);
      return;
    }
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      setAccount(session ? { id: session.user.id, email: session.user.email } : null);
    });
    return () => data.subscription.unsubscribe();
  }, []);
  return <AccountContext.Provider value={account}>{children}</AccountContext.Provider>;
};

// 방 안에서도 현재 계정의 전적을 보거나 이 브라우저에서 로그아웃할 수 있다.
export const AccountNavigation = () => {
  const account = useAccount();
  const pathname = usePathname();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const next = encodeURIComponent(safeReturnPath(pathname));

  const logout = async () => {
    setPending(true);
    setError("");
    try {
      const result = await getAuthClient()?.auth.signOut({ scope: "local" });
      if (result?.error) throw result.error;
    } catch {
      setError("로그아웃하지 못했어요. 연결을 확인하고 다시 시도해 주세요.");
    } finally {
      setPending(false);
    }
  };

  if (!authConfigured || account === undefined || pathname === "/auth/callback") return null;
  return (
    <nav className="account-nav" aria-label="계정">
      {account ? <>
        {pathname !== "/history" && <Link href={`/history?next=${next}`}>내 전적</Link>}
        <button type="button" onClick={logout} disabled={pending}>{pending ? "로그아웃 중…" : "로그아웃"}</button>
        {error && <span role="alert" className="error">{error}</span>}
      </> : pathname !== "/login" && <Link href={`/login?next=${next}`}>로그인</Link>}
    </nav>
  );
};
