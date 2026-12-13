"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useState, type FormEvent } from "react";
import { useAccount } from "../auth/account-provider";
import { authConfigured, getAuthClient, googleLoginEnabled, prepareAuthRedirect, safeReturnPath } from "../auth/client";

// 인증 서비스의 오류 코드를 사용자가 다음에 취할 수 있는 행동으로 안내한다.
const authErrorMessage = (code?: string, status?: number) => {
  if (code === "invalid_credentials") return "이메일 또는 비밀번호를 확인해 주세요.";
  if (code === "email_not_confirmed") return "메일함에서 가입 확인 링크를 먼저 열어 주세요.";
  if (code === "weak_password") return "비밀번호가 너무 약해요. 더 길고 복잡한 비밀번호를 입력해 주세요.";
  if (code === "user_already_exists") return "이미 가입한 이메일이에요. 로그인해 주세요.";
  if (code === "email_address_invalid") return "사용할 수 있는 이메일 주소를 입력해 주세요.";
  if (status === 429) return "요청이 많아요. 잠시 후 다시 시도해 주세요.";
  return "인증 요청을 완료하지 못했어요. 입력한 정보와 연결 상태를 확인해 주세요.";
};

// 이메일 또는 Google로 인증한 뒤 요청을 시작한 화면으로 돌아간다.
const LoginPage = ({ searchParams }: { searchParams: Promise<{ next?: string | string[]; reauth?: string | string[] }> }) => {
  const params = use(searchParams);
  const next = safeReturnPath(params.next);
  const reauth = next === "/account/delete" && params.reauth === "1";
  const router = useRouter();
  const account = useAccount();
  const [signUp, setSignUp] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (account && !reauth) router.replace(next);
  }, [account, next, reauth, router]);

  const submitEmail = async (event: FormEvent) => {
    event.preventDefault();
    const client = getAuthClient();
    if (!client || pending) return;
    setError("");
    setNotice("");
    setPending(true);
    try {
      const credentials = { email: email.trim(), password };
      const result = signUp
        ? await client.auth.signUp({ ...credentials, options: { emailRedirectTo: prepareAuthRedirect(next) } })
        : await client.auth.signInWithPassword(credentials);
      if (result.error) {
        setError(authErrorMessage(result.error.code, result.error.status));
      } else if (reauth && result.data.session) {
        router.replace(next);
      } else if (!result.data.session && signUp) {
        setPassword("");
        setSignUp(false);
        setNotice("메일함에서 가입 확인 링크를 열어 주세요. 확인을 마치면 이메일로 로그인할 수 있어요.");
      }
    } catch {
      setError("인증 서비스에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      setPending(false);
    }
  };

  const loginWithGoogle = async () => {
    const client = getAuthClient();
    if (!client || pending) return;
    setError("");
    setNotice("");
    setPending(true);
    try {
      if (!await googleLoginEnabled()) {
        setError("현재 Google 로그인을 사용할 수 없어요. 이메일 로그인을 이용해 주세요.");
        setPending(false);
        return;
      }
      const { error } = await client.auth.signInWithOAuth({
        provider: "google", options: {
          redirectTo: prepareAuthRedirect(next),
          queryParams: reauth ? { prompt: "select_account" } : undefined,
        },
      });
      if (error) throw error;
    } catch {
      setError("Google 로그인을 시작할 수 없어요. 잠시 후 다시 시도해 주세요.");
      setPending(false);
    }
  };

  return (
    <main className="panel auth-panel">
      <h1>{reauth ? "탈퇴할 계정 확인" : signUp ? "회원가입" : "로그인"}</h1>
      {reauth ? <p className="intro">탈퇴할 계정으로 다시 로그인해 주세요. 로그인한 뒤 계정과 삭제할 내용을 다시 확인해요.</p> : <p className="intro">
        로그인하면 참여한 게임과 승패를 내 전적에 보관해요. 계정과 전적에 사용하는 정보는{" "}
        <Link href="/privacy">개인정보 처리방침</Link>에서 확인할 수 있어요.
      </p>}
      {!authConfigured ? <p role="status">이 환경에서는 로그인 설정이 필요해요.</p>
        : account === undefined || (account && !reauth) ? <p role="status">계정을 확인하고 있어요…</p>
        : <>
          <button className="google-login" type="button" disabled={pending} onClick={loginWithGoogle}>Google로 로그인</button>
          <form className="email-form" onSubmit={submitEmail}>
            <label htmlFor="auth-email">이메일</label>
            <input id="auth-email" name="email" type="email" autoComplete="email" required
              value={email} onChange={(event) => setEmail(event.target.value)} disabled={pending} />
            <label htmlFor="auth-password">비밀번호</label>
            <input id="auth-password" name="password" type="password" autoComplete={signUp ? "new-password" : "current-password"}
              required minLength={signUp ? 6 : undefined} value={password}
              onChange={(event) => setPassword(event.target.value)} disabled={pending} />
            {error && <p className="error" role="alert">{error}</p>}
            {notice && <p className="feedback" role="status">{notice}</p>}
            <button className="primary" type="submit" disabled={pending}>
              {pending ? "잠시만요…" : signUp ? "이메일로 가입하기" : "이메일로 로그인"}
            </button>
          </form>
          {!reauth && <button type="button" className="auth-switch" disabled={pending} onClick={() => {
            setSignUp(!signUp); setPassword(""); setError(""); setNotice("");
          }}>{signUp ? "기존 계정으로 로그인" : "이메일로 회원가입"}</button>}
        </>}
      {reauth ? <Link className="auth-back" href="/account/delete">취소</Link>
        : <Link className="auth-back" href={next.startsWith("/rooms/") ? next : "/"}>로그인 없이 계속하기</Link>}
    </main>
  );
};

export default LoginPage;
