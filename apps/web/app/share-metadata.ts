import type { Metadata } from "next";

/**
 * 메인과 초대 링크에서 같은 브랜드 이미지에 각 화면의 제목과 설명을 담는다.
 * @example createShareMetadata("다음판 콜?", "친구와 함께 즐기는 웹 파티게임", "/")
 */
export const createShareMetadata = (title: string, description: string, path: string): Metadata => {
  const image = { url: "/share/next-round-call.jpg", width: 1200, height: 630, alt: "다음판 콜? 웹 파티게임" };
  return {
    title,
    description,
    openGraph: {
      type: "website", locale: "ko_KR", siteName: "다음판 콜?",
      title, description, url: path, images: [image],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
};
