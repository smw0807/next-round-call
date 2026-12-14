"use client";

import { useId, useRef } from "react";
import { formatPlayerCount, gameOptions } from "./rooms/[roomId]/game-options";

// 메인과 대기실에서 게임을 시작하기 전에 인원, 진행 방법, 득점 규칙을 살펴보는 안내 창이다.
export const GameRulesGuide = () => {
  const guideId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  return <>
    <button type="button" className="guide-button" ref={opener} aria-haspopup="dialog" aria-controls={guideId}
      onClick={() => dialog.current?.showModal()}>게임 안내</button>
    <dialog id={guideId} ref={dialog} className="game-modal rules-guide" closedby="any"
      aria-labelledby={`${guideId}-title`} onClose={() => opener.current?.focus()}>
      <header className="guide-header">
        <h2 id={`${guideId}-title`}>게임 종류와 규칙</h2>
        <button type="button" className="guide-button" onClick={() => dialog.current?.close()}>닫기</button>
      </header>
      <div className="guide-content">
        {Object.values(gameOptions).map(game => (
          <details key={game.id} name={guideId} className="guide-game">
            <summary><strong>{game.title}</strong><span>{formatPlayerCount(game)}</span></summary>
            <div className="guide-rules">
              <ol>{game.rules.map(rule => <li key={rule}>{rule}</li>)}</ol>
              <p><strong>득점</strong> {game.scoring}</p>
            </div>
          </details>
        ))}
        <p className="guide-goal">이번 경기에서 방장이 정한 목표 점수에 먼저 도달하면 우승해요. 같은 판에 함께 도달하면 공동 우승이에요.</p>
      </div>
    </dialog>
  </>;
};
