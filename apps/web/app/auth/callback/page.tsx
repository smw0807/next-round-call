"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { getAuthClient, safeReturnPath, takeAuthReturnPath } from "../client";

const receiptKey = "next-round-call.auth-completed";

// 일회용 코드와 검증된 계정을 같이 해시해, 같은 탭의 짧은 콜백 재방문만 식별한다.
const confirmationDigest = async (code: string, accountId: string) => {
  if (!window.crypto.subtle) return null;
  const bytes = new TextEncoder().encode(`${code}:${accountId}`);
  const hash = await window.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

// 새 인증 코드는 교환하고, 이미 이 계정으로 성공한 동일한 콜백이면 직전 복귀 위치를 사용한다.
const completeCallback = async () => {
  const query = new URLSearchParams(window.location.search);
  const code = query.get("code");
  const client = getAuthClient();
  if (client && code && !query.has("error")) {
    const stored = window.sessionStorage.getItem(receiptKey);
    if (stored) {
      const [fingerprint, until, next] = stored.split(" ");
      const { data } = await client.auth.getSession();
      if (data.session && Number(until) > Date.now() &&
          fingerprint === await confirmationDigest(code, data.session.user.id)) {
        return { success: true, next: safeReturnPath(next) };
      }
    }
    const { data, error } = await client.auth.exchangeCodeForSession(code);
    if (!error && data.session) {
      const next = takeAuthReturnPath();
      const fingerprint = await confirmationDigest(code, data.session.user.id);
      if (fingerprint) {
        window.sessionStorage.setItem(receiptKey, `${fingerprint} ${Date.now() + 120_000} ${next}`);
      }
      return { success: true, next };
    }
  }
  return { success: false, next: takeAuthReturnPath() };
};

// 가입 확인 또는 Google 동의를 마친 브라우저에서 일회용 코드를 한 번만 교환한다.
const AuthCallbackPage = () => {
  const exchange = useRef<ReturnType<typeof completeCallback> | null>(null);
  const [failed, setFailed] = useState(false);
  const [returnPath, setReturnPath] = useState("/");
  useEffect(() => {
    let active = true;
    exchange.current ??= completeCallback().catch(() => ({ success: false, next: takeAuthReturnPath() }));
    void exchange.current.then(({ success, next }) => {
      if (!active) return;
      if (success) {
        // 세션 저장을 마친 뒤 한 번만 이동해 콜백을 다시 렌더링하거나 교환하지 않는다.
        window.location.replace(next);
        return;
      }
      window.history.replaceState(window.history.state, "", "/auth/callback");
      setReturnPath(next);
      setFailed(true);
    });
    return () => { active = false; };
  }, []);

  return (
    <main className="panel">
      <h1>로그인 확인</h1>
      {failed ? <>
        <p className="intro" role="alert">로그인을 마치지 못했어요. 이메일 가입을 확인했다면 이메일과 비밀번호로 로그인해 주세요.</p>
        <Link href={returnPath === "/account/delete"
          ? "/login?next=/account/delete&reauth=1"
          : `/login?next=${encodeURIComponent(returnPath)}`}>로그인 화면으로</Link>
      </> : <p className="intro" role="status">인증을 마치고 돌아가고 있어요…</p>}
    </main>
  );
};

export default AuthCallbackPage;
