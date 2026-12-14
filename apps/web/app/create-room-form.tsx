"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { NicknameForm } from "./nickname-form";
import { enterRoom } from "./room-api";

// 방장의 닉네임으로 방을 만들고 초대 링크가 있는 대기실로 이동한다.
export const CreateRoomForm = () => {
  const router = useRouter();
  const [navigating, startTransition] = useTransition();

  const createRoom = async (nickname: string) => {
    const room = await enterRoom(nickname);
    startTransition(() => router.push(`/rooms/${encodeURIComponent(room.roomId)}`));
  };

  return <NicknameForm actionLabel="방 만들기" onSubmit={createRoom} waiting={navigating} />;
};
