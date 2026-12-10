import { useRef, useState, type FormEvent } from "react";

type NicknameFormProps = {
  actionLabel: string;
  onSubmit: (nickname: string) => Promise<void>;
  waiting?: boolean;
};

// 방 생성과 입장에서 닉네임을 입력받고 실패하면 수정할 수 있게 한다.
export const NicknameForm = ({ actionLabel, onSubmit, waiting = false }: NicknameFormProps) => {
  const [nickname, setNickname] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);

  // 연속 입력으로 같은 작업을 두 번 전송하지 않는다.
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || waiting) return;
    const trimmed = nickname.trim();
    if (!trimmed || Array.from(trimmed).length > 12 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(nickname)) {
      setError("닉네임은 줄바꿈과 제어 문자 없이 1~12자로 입력해 주세요.");
      return;
    }
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      await onSubmit(trimmed);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "다시 시도해 주세요.");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <label htmlFor="nickname">닉네임</label>
      <input id="nickname" name="nickname" autoComplete="nickname" placeholder="1~12자로 입력"
        value={nickname} required disabled={pending || waiting} aria-invalid={Boolean(error)}
        aria-describedby={error ? "nickname-error" : undefined}
        onChange={(event) => { setNickname(event.target.value); setError(""); }} />
      {error && <p className="error" id="nickname-error" role="alert">{error}</p>}
      <button className="primary" type="submit" disabled={pending || waiting}>
        {pending || waiting ? "잠시만요…" : actionLabel}
      </button>
    </form>
  );
};
