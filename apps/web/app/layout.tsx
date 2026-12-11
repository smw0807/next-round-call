import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccountNavigation, AccountProvider } from "./auth/account-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "다음판 콜?",
  description: "친구와 함께 즐기는 웹 파티게임",
};

// 모든 화면에 한국어 문서 설정을 적용한다.
const RootLayout = ({ children }: Readonly<{ children: ReactNode }>) => (
  <html lang="ko">
    <body>
      <AccountProvider>
        <header className="site-header">
          <Link className="brand" href="/">
            <span className="die" aria-hidden="true" />
            다음판 콜?
          </Link>
          <AccountNavigation />
        </header>
        {children}
      </AccountProvider>
    </body>
  </html>
);

export default RootLayout;
