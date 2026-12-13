/** 테스트에 사용할 수 있는 루프백 주소인지 확인한다. @example isLocalEndpoint(url, ["postgresql:"]) */
export const isLocalEndpoint = (value, protocols) => {
  const parsed = URL.parse(value ?? "");
  return parsed && protocols.includes(parsed.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
    && !parsed.searchParams.has("host") && !parsed.searchParams.has("hostaddr");
};
