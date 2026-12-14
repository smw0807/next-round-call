import type { Metadata } from "next";
import { CreateRoomForm } from "./create-room-form";
import { GameRulesGuide } from "./game-rules-guide";
import { createShareMetadata } from "./share-metadata";

export const metadata: Metadata = {
  ...createShareMetadata(
    "다음판 콜? | 친구와 하는 온라인 파티게임",
    "친구와 미니게임으로 내기 하는 사이트예요. 초대 링크 하나로 모여 단어 라이어, 베스킨라빈스31 등 게임을 설치나 로그인 없이 즐겨 보세요.",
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
    <p className="intro">
      닉네임으로 방을 만들고 친구에게 초대 링크를 보내세요.
      둘이서 커피 내기를 할 땐 베스킨라빈스31, 셋이 모여 점심 내기를 할 땐 라이어 게임은 어때요?
    </p>
    <CreateRoomForm />
  </main>
);

export default HomePage;
