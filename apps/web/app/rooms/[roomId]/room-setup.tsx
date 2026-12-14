import { useState, type FormEvent } from "react";
import { parseTargetScore, type Room } from "../../room-api";
import { GamePicker } from "./game-picker";
import { useGameMutation } from "./use-game-mutation";

// 방장이 입력을 마치고 저장한 목표로만 게임을 시작한다.
export const RoomSetup = ({ room, onRoom }: { room: Room; onRoom: (room: Room) => void }) => {
  const [draft, setDraft] = useState<{ value: string; originalTarget: number } | null>(null);
  const [savedRevision, setSavedRevision] = useState<number | null>(null);
  const { submit, pending, error } = useGameMutation(room.roomId, room.gameRevision, onRoom);
  const value = draft?.value ?? String(room.targetScore);
  const score = parseTargetScore(value);
  const valid = score !== null;
  const dirty = !valid || score !== room.targetScore;
  const changedElsewhere = draft !== null && dirty && draft.originalTarget !== room.targetScore;
  let help = "게임을 시작하면 목표 점수가 고정돼요.";
  if (!valid) {
    help = Number(value) > Number.MAX_SAFE_INTEGER ? "더 작은 목표 점수를 입력해 주세요." : "1 이상의 정수를 입력해 주세요.";
  } else if (changedElsewhere) {
    help = `다른 탭에서 목표를 ${room.targetScore}점으로 변경했어요. 입력한 값으로 바꾸려면 저장해 주세요.`;
  } else if (dirty) {
    help = `현재 목표는 ${room.targetScore}점이에요. 입력한 값을 적용하려면 저장해 주세요.`;
  } else if (savedRevision === room.gameRevision) {
    help = `목표 점수 ${room.targetScore}점을 저장했어요.`;
  }

  // 폴링으로 방 정보가 바뀌어도 작성 중인 값을 덮어쓰지 않는다.
  const changeScore = (value: string) => {
    setSavedRevision(null);
    setDraft(value === String(room.targetScore) ? null : { value, originalTarget: room.targetScore });
  };

  // 서버가 저장을 확인한 버전에서만 저장 완료 메시지를 표시한다.
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || !valid || pending) return;
    const updated = await submit("target-score", { targetScore: score, expectedRevision: room.gameRevision });
    if (updated) {
      setDraft(null);
      setSavedRevision(updated.gameRevision);
    }
  };

  return (
    <section className="room-setup">
      <form onSubmit={save} aria-busy={pending} noValidate>
        <label htmlFor="target-score">목표 점수</label>
        <div className="link-row">
          <input id="target-score" inputMode="numeric" autoComplete="off" value={value} disabled={pending}
            aria-invalid={!valid} aria-describedby="target-score-help" onChange={(event) => changeScore(event.target.value)} />
          <button type="submit" disabled={pending || !valid || !dirty}>목표 점수 저장</button>
        </div>
        <p id="target-score-help" className={valid ? "game-note" : "error"} role="status">{help}</p>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      <GamePicker room={room} onRoom={onRoom} startBlocked={pending || dirty} />
    </section>
  );
};
