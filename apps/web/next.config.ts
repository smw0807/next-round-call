import type { NextConfig } from "next";

const apiOrigin = process.env.API_ORIGIN ?? "http://127.0.0.1:3001";

const nextConfig: NextConfig = {
  // 로그인과 개인 계정 화면은 검색 결과에서 제외한다.
  headers() {
    return ["/login", "/history", "/auth/:path*", "/account/:path*"].map(source => ({
      source, headers: [{ key: "X-Robots-Tag", value: "noindex" }],
    }));
  },
  // 브라우저가 웹과 같은 출처에서 게스트 쿠키로 API를 호출하도록 전달한다.
  rewrites() {
    return [{ source: "/api/:path*", destination: `${apiOrigin}/:path*` }];
  },
};

export default nextConfig;
