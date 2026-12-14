# 개발 환경과 테스트

기본 실행 명령은 [README의 로컬 실행](../README.md#로컬에서-실행하기)에 있다. `apps/web`은 화면과 같은 출처의 `/api/*` 요청을 `apps/api`의 NestJS로 전달한다. 공유 URL에는 웹 주소를 사용한다.

## 로컬 플레이

- 웹 기본 주소는 `http://127.0.0.1:3000`, API 상태 확인 주소는 `http://127.0.0.1:3001/health`다. 따로 실행할 때는 루트에서 `pnpm dev:web`과 `pnpm dev:api`를 각각 실행한다.
- 하나의 브라우저 프로필에서 여러 탭을 열면 같은 게스트로 돌아온다. 다른 참가자는 시크릿 창, 별도 프로필 또는 다른 기기로 입장시킨다.
- 같은 Wi-Fi의 휴대폰에서 테스트하려면 API는 기본 주소에서 실행하고, 웹은 아래처럼 컴퓨터의 실제 LAN IP로 실행한다. 방장도 그 IP로 웹을 열어야 복사한 링크로 휴대폰에서 접근할 수 있다.

```bash
pnpm --filter @next-round-call/web exec next dev --hostname 192.168.1.10 --port 3000
```

## 로그인과 DB 연결

`DATABASE_URL`을 설정하면 API가 방·게스트 세션·진행 중인 판을 PostgreSQL에 저장하고 재시작 시 복원한다. 이메일·Google 로그인과 개인 전적까지 사용할 때는 웹과 API에 같은 Supabase 프로젝트를 설정한다.

| 환경 파일 | 변수 | 용도 |
| --- | --- | --- |
| [웹 예시](../apps/web/.env.example) → `apps/web/.env.local` | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | 브라우저용 프로젝트 URL과 공개 키 |
| 웹 | `API_ORIGIN`, `SITE_ORIGIN` | 각각 NestJS로 요청을 전달할 주소와 검색·공유에 쓸 웹 대표 주소. 별도 도메인으로 배포할 때 설정한다. |
| [API 예시](../apps/api/.env.example) → `apps/api/.env` | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `DATABASE_URL` | Supabase Auth 사용자 확인과 서버 전용 DB 연결 |
| API | `HISTORY_OUTBOX_PATH` | 재전송할 개인 전적을 담는 SQLite 파일 경로. 기본값은 API 작업 디렉터리의 `.data/history-outbox.sqlite`다. |

1. 개발용 Supabase 프로젝트를 준비한다. Docker에서 로컬 환경을 사용하려면 저장소 루트에서 `npx supabase start`를 실행하고 `npx supabase status`에서 URL과 키를 확인한다. 호스팅 프로젝트에는 [SQL 마이그레이션](../supabase/migrations)을 파일명 순서로 적용한다. 이미 운영 중인 DB에는 미적용 파일만 적용한다. 테이블·함수·행 수준 보안(RLS)의 원본은 SQL이며, [Prisma 모델](../apps/api/prisma/schema.prisma)은 해당 테이블에 매핑된다.
2. 두 환경 예시를 복사해 필요한 값을 채운다. 호스팅 DB에는 **Connect → Session pooler**의 PostgreSQL 연결 문자열을 사용한다. 비밀번호의 특수 문자는 URL 인코딩하고, 인증 기관 파일이 필요하면 `sslrootcert`에 API가 읽을 수 있는 경로를 지정한다. API는 원격 연결에 `sslmode=verify-full`을 적용한다.
3. Supabase Auth에서 이메일 가입을 켜고 Site URL을 웹 주소로 설정한다. Redirect URLs에는 웹의 `/auth/callback`을 등록한다. 로컬 예시는 `http://127.0.0.1:3000/auth/callback`이다.
4. Google 로그인을 사용할 때는 Supabase Auth의 Google 공급자를 켜고 Google OAuth 클라이언트 ID와 비밀번호(Client Secret)를 해당 공급자에 설정한다. Google OAuth 클라이언트의 승인된 리디렉션 URI에 **Supabase Google 공급자 설정이 표시하는 콜백 URL**을 등록한다. Google에서 Supabase로 돌아온 뒤 웹의 `/auth/callback`으로 이동하는 흐름이다. 설정을 마치면 웹과 API를 다시 실행한다. [Supabase Google 로그인 가이드](https://supabase.com/docs/guides/auth/social-login/auth-google)

별도 API용 DB 역할을 쓰는 경우, 방·게스트 테이블의 읽기·쓰기·삭제와 `room_guest_sessions` 조회에 필요한 권한 및 RLS 정책을 설정한다. API는 `valid_room_members(jsonb)`, `active_guest_session(text)`, `record_match_results(jsonb)`를 사용하고, 개인 전적 조회 시 트랜잭션 안에서 `authenticated` 역할로 전환한다. 회원 탈퇴에 필요한 `public.withdraw_account(uuid)` 실행 권한은 서버 DB 역할에 부여한다. 전적 삭제용 `public.erase_account_history(uuid)`는 운영자 전용이다. [계정과 저장 권한](supabase-auth-history.md)

## 검증 명령

저장소 루트에서 실행한다. PR의 GitHub Actions도 타입 검사, 웹·API 빌드, API 테스트를 이 순서로 실행한다.

```bash
pnpm typecheck
pnpm build
pnpm --filter @next-round-call/api test
```

아래 통합 테스트는 마이그레이션을 적용한 **별도의 로컬 Supabase**에서 실행한다. 테스트가 사용할 값을 명령을 실행하는 셸 환경 변수로 지정한다.

| 명령 | 필요한 환경 변수 | 확인하는 동작 |
| --- | --- | --- |
| `pnpm --filter @next-round-call/api test:supabase` | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `DATABASE_URL` | 임시 계정의 Auth 인증, 계정별 전적 격리와 정산 재시도. 서버 비밀 키는 테스트 계정 생성·삭제에 사용한다. |
| `pnpm --filter @next-round-call/api test:room-persistence` | `ROOM_TEST_DATABASE_URL` | API 강제 종료 후 다섯 게임의 진행·비공개 상태 복구, 마감과 중복 정산 |
| `pnpm --filter @next-round-call/api test:room-retention` | `ROOM_TEST_DATABASE_URL` | 방과 게스트 식별자 만료, 다른 방과 개인 전적 보존 |

방 복원 테스트는 API를 재시작하고, 만료 테스트는 DB 전체에서 기한이 지난 방을 정리한다. 두 테스트에는 다른 API가 사용하지 않는 로컬 DB를 지정한다.
