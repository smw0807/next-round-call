import type { Metadata } from "next";
import { createShareMetadata } from "../../share-metadata";
import { RoomLobby } from "./room-lobby";

// 공유 카드에는 초대 주소만 사용해 입장 전에도 방 정보 조회 없이 표시한다.
export const generateMetadata = async ({ params }: PageProps<"/rooms/[roomId]">): Promise<Metadata> => {
  const { roomId } = await params;
  return {
    ...createShareMetadata(
      "다음판 콜? · 친구가 게임방에 초대했어요",
      "닉네임만 입력하고 친구들과 미니게임을 함께 즐기세요.",
      `/rooms/${encodeURIComponent(roomId)}`,
    ),
    robots: { index: false },
  };
};

// 초대 주소가 바뀌면 이전 방의 참가자 상태를 비우고 새 방을 확인한다.
const RoomPage = async ({ params }: PageProps<"/rooms/[roomId]">) => {
  const { roomId } = await params;
  return <RoomLobby key={roomId} roomId={roomId} />;
};

export default RoomPage;
