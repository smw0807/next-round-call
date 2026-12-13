import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const returnKey = "next-round-call.auth-return";
let client: SupabaseClient | undefined;

export const authConfigured = Boolean(url && publishableKey);

/**
 * 브라우저의 모든 화면이 같은 PKCE 세션을 사용하도록 클라이언트를 한 번만 만든다.
 * @example const auth = getAuthClient()?.auth;
 */
export const getAuthClient = () => {
  if (typeof window === "undefined" || !url || !publishableKey) return null;
  client ??= createClient(url, publishableKey, {
    auth: { flowType: "pkce", detectSessionInUrl: false },
  });
  return client;
};

/**
 * 공개된 Auth 설정으로 사용자가 Google 동의 화면까지 이동할 수 있는지 확인한다.
 * @example if (await googleLoginEnabled()) await client.auth.signInWithOAuth(options);
 */
export const googleLoginEnabled = async () => {
  if (!url || !publishableKey) return false;
  const response = await fetch(new URL("/auth/v1/settings", url), {
    headers: { apikey: publishableKey }, cache: "no-store", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("인증 설정을 읽을 수 없어요.");
  const settings: unknown = await response.json();
  return typeof settings === "object" && settings !== null && "external" in settings &&
    typeof settings.external === "object" && settings.external !== null &&
    "google" in settings.external && settings.external.google === true;
};

/**
 * 로그인 후 되돌아갈 수 있는 앱 화면만 허용한다.
 * @example safeReturnPath("/rooms/a51d9c") // "/rooms/a51d9c"
 */
export const safeReturnPath = (value: unknown): string =>
  typeof value === "string" && (value === "/history" || value === "/account/delete" || /^\/rooms\/[\w-]+$/.test(value)) ? value : "/";

/**
 * 확인 메일이 새 탭에서 열려도 돌아갈 수 있게 허용된 앱 경로를 보관한다.
 * @example const redirectTo = prepareAuthRedirect("/rooms/a51d9c");
 */
export const prepareAuthRedirect = (next: string) => {
  window.localStorage.setItem(returnKey, safeReturnPath(next));
  return new URL("/auth/callback", window.location.origin).href;
};

/**
 * 인증이 끝난 후 저장해 둔 복귀 경로를 한 번만 소비한다.
 * @example router.replace(takeAuthReturnPath());
 */
export const takeAuthReturnPath = () => {
  try {
    const next = safeReturnPath(window.localStorage.getItem(returnKey));
    window.localStorage.removeItem(returnKey);
    return next;
  } catch {
    return "/";
  }
};
