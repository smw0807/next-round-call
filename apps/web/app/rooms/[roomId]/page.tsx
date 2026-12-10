import { RoomLobby } from "./room-lobby";

// 초대 주소가 바뀌면 이전 방의 참가자 상태를 비우고 새 방을 확인한다.
const RoomPage = async ({ params }: PageProps<"/rooms/[roomId]">) => {
  const { roomId } = await params;
  return <RoomLobby key={roomId} roomId={roomId} />;
};

export default RoomPage;
