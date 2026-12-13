"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { NicknameForm } from "./nickname-form";
import { GameRulesGuide } from "./game-rules-guide";
import { enterRoom } from "./room-api";

// 방장의 닉네임으로 방을 만들고 초대 링크가 있는 대기실로 이동한다.
const HomePage = () => {
  const router = useRouter();
  const [navigating, startTransition] = useTransition();

  const createRoom = async (nickname: string) => {
    const room = await enterRoom(nickname);
    startTransition(() => router.push(`/rooms/${encodeURIComponent(room.roomId)}`));
  };

  return (
    <main className="panel">
      <div className="panel-heading"><h1>방 만들기</h1><GameRulesGuide /></div>
      <p className="intro">방에서 쓸 닉네임을 정하고, 초대 링크로 친구를 불러보세요.</p>
      <NicknameForm actionLabel="방 만들기" onSubmit={createRoom} waiting={navigating} />
    </main>
  );
};

export default HomePage;
