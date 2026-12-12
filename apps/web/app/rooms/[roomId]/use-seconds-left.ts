import { useEffect, useState } from "react";

/**
 * 서버에서 알려준 남은 시간을 기준으로 다음 접속 확인 사이의 카운트다운을 표시한다.
 * @example const seconds = useSecondsLeft(game.endsAt, game.serverNow);
 */
export const useSecondsLeft = (endsAt: number | null, serverNow: number) => {
  const duration = Math.max(0, (endsAt ?? serverNow) - serverNow);
  const [seconds, setSeconds] = useState(Math.ceil(duration / 1000));
  useEffect(() => {
    const localEnd = performance.now() + duration;
    const tick = () => setSeconds(Math.max(0, Math.ceil((localEnd - performance.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [duration, serverNow]);
  return seconds;
};
