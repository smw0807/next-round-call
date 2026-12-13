"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { useAccount } from "../../auth/account-provider";
import { getAuthClient } from "../../auth/client";

// 사용자가 확인한 계정과 현재 세션이 같을 때만 탈퇴를 요청한다.
const DeletionForm = ({ accountId, email, onDeleted }: {
  accountId: string; email?: string; onDeleted: (id: string) => void;
}) => {
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const client = getAuthClient();
    if (!client || submitting.current || confirmation !== "탈퇴" || needsLogin) return;
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      const { data } = await client.auth.getSession();
      const session = data.session;
      if (!session || session.user.id !== accountId) {
        setNeedsLogin(true);
        setError("로그인한 계정이 바뀌었거나 세션이 만료됐어요. 탈퇴할 계정을 다시 확인해 주세요.");
        return;
      }
      const response = await fetch("/api/me/account", {
        method: "DELETE", cache: "no-store",
        headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ accountId, confirmation }),
      });
      if (response.status === 401 || response.status === 403 || response.status === 409) {
        setNeedsLogin(true);
        setError(response.status === 403 ? "회원 탈퇴는 최근 10분 이내에 로그인한 계정으로 진행할 수 있어요."
          : response.status === 409 ? "로그인한 계정이 바뀌었어요. 탈퇴할 계정을 다시 확인해 주세요."
          : "로그인이 만료됐어요. 다시 로그인해 주세요.");
        return;
      }
      if (response.status !== 204) {
        setError("탈퇴를 처리하지 못했어요. 잠시 후 다시 시도하거나 개인정보 문의로 연락해 주세요.");
        return;
      }
      onDeleted(accountId);
      // 요청 도중 다른 계정으로 전환했다면 그 계정의 세션은 유지한다.
      const current = await client.auth.getSession();
      if (current.data.session?.user.id === accountId) await client.auth.signOut({ scope: "local" });
    } catch {
      setError("연결이 끊겨 처리 결과를 확인하지 못했어요. 연결 상태를 확인한 뒤 다시 시도해 주세요.");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  return <>
    <p className="intro">탈퇴하면 다음판 콜? 계정과 개인 전적을 영구 삭제해요. 같은 이메일로 다시 가입해도 전적을 복구할 수 없어요.</p>
    <p className="delete-account-id">탈퇴할 계정 <strong>{email ?? accountId}</strong></p>
    <p>방의 닉네임과 게임 기록은 방의 마지막 활동 후 7일까지 보관해요. 탈퇴 후에도 게스트로 게임을 계속할 수 있어요.</p>
    <form className="email-form" onSubmit={submit}>
      <label htmlFor="delete-confirmation">계속하려면 ‘탈퇴’를 입력해 주세요.</label>
      <input id="delete-confirmation" autoComplete="off" required value={confirmation}
        disabled={pending || needsLogin} onChange={(event) => setConfirmation(event.target.value)} />
      {error && <p className="error" role="alert">{error}</p>}
      {needsLogin ? <Link className="auth-back" href="/login?next=/account/delete&reauth=1">다시 로그인</Link>
        : <button className="primary delete-account-button" type="submit" disabled={pending || confirmation !== "탈퇴"}>
          {pending ? "탈퇴 처리 중…" : "계정과 개인 전적 영구 삭제"}
        </button>}
    </form>
    {!pending && <Link className="auth-back" href="/history">취소하고 내 전적으로</Link>}
  </>;
};

// 계정이 전환되면 확인 입력을 비우고 탈퇴 성공은 로그아웃 후에도 알려 준다.
const DeleteAccountPage = () => {
  const account = useAccount();
  const [deletedId, setDeletedId] = useState("");
  const completed = Boolean(deletedId && (!account || account.id === deletedId));
  return (
    <main className="panel">
      <h1>{completed ? "회원 탈퇴 완료" : "회원 탈퇴"}</h1>
      {completed ? <>
        <p className="intro" role="status">계정과 개인 전적을 삭제했어요.</p>
        <Link href="/">게스트로 계속하기</Link>
      </> : account === undefined ? <p role="status">계정을 확인하고 있어요…</p>
        : account ? <DeletionForm key={account.id} accountId={account.id} email={account.email} onDeleted={setDeletedId} />
        : <>
          <p className="intro">탈퇴하려면 삭제할 계정으로 <Link href="/login?next=/account/delete">로그인</Link>해 주세요.
            로그인하기 어려우면 <Link href="/privacy/requests">개인정보 문의</Link>로 계정 삭제를 요청할 수 있어요.</p>
          <Link href="/">첫 화면으로</Link>
        </>}
    </main>
  );
};

export default DeleteAccountPage;
