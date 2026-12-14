import type { Metadata } from "next";
import { CreateRoomForm } from "./create-room-form";
import { GameRulesGuide } from "./game-rules-guide";
import { createShareMetadata } from "./share-metadata";

export const metadata: Metadata = {
  ...createShareMetadata(
    "다음판 콜? | 친구와 링크로 즐기는 웹 파티게임",
    "방을 만들고 친구에게 초대 링크를 보내세요. 로그인 없이 단어 라이어, 눈치 넘버 등 5가지 미니게임을 함께 즐길 수 있어요.",
    "/",
  ),
  alternates: { canonical: "/" },
  verification: {
    other: {
      "naver-site-verification": "6fb02c01e3d9ce5393acdf0f65864ae6faa02cb7",
      "google-adsense-account": "ca-pub-2744752399044248",
    },
  },
};

// 첫 화면에서 게임 규칙을 확인하거나 닉네임으로 방을 만든다.
const HomePage = () => (
  <main className="panel">
    <div className="panel-heading"><h1>방 만들기</h1><GameRulesGuide /></div>
    <p className="intro">방에서 쓸 닉네임을 정하고, 초대 링크로 친구를 불러보세요.</p>
    <CreateRoomForm />
  </main>
);

export default HomePage;
