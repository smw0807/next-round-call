import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "다음판 콜?",
  description: "친구와 함께 즐기는 웹 파티게임",
};

// 모든 화면에 한국어 문서 설정을 적용한다.
const RootLayout = ({ children }: Readonly<{ children: ReactNode }>) => (
  <html lang="ko">
    <body>{children}</body>
  </html>
);

export default RootLayout;
