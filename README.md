# 다음판 콜?

친구를 링크로 초대해 미니게임을 즐기고, 같은 방에서 여러 판의 점수와 순위를 확인하는 웹 파티게임입니다.

## 첫 번째 목표: 방 만들기와 참가

1. 방장이 방을 만들고 초대 링크를 복사합니다.
2. 친구가 링크를 열어 닉네임을 입력하면 같은 방에 들어옵니다.
3. 대기실에 접속한 사람만 참가자 목록에 표시됩니다. 같은 브라우저의 여러 탭은 한 명으로 보이며 마지막 대기실 탭을 닫으면 목록에서 사라집니다.
4. 새로고침해도 같은 참가자로 돌아옵니다.
5. 방장은 대기실에서 **목표 점수**를 정합니다. 기본값은 3점이며, 바꾸려면 1 이상의 정수를 입력해 저장합니다. **게임 시작**을 누르면 목표가 고정되고 게임 선택 창이 열립니다. **단어 라이어**는 3명 이상, **OddBid 경매**와 **눈치 넘버**는 3~6명이 접속하면 시작할 수 있습니다.

서로 다른 두 휴대폰으로 초대부터 재입장까지 확인하는 것을 첫 번째 완료 기준으로 삼습니다.

## 단어 라이어

시민들은 같은 제시어를 보고, 무작위로 선정된 라이어 한 명은 카테고리만 봅니다. 각자 자기 차례에 글로 힌트를 하나씩 남긴 뒤, 자신을 제외한 한 명에게 비밀 투표합니다. 라이어가 단독 최다 득표자라면 마지막으로 제시어를 한 번 맞힐 수 있습니다. 맞히면 라이어의 역전승, 틀리면 시민의 승리입니다. 시민이 지목되거나 최다 득표가 동률이면 라이어가 이깁니다.

라운드 도중 들어온 친구는 관전하다가 다음 판에 참여할 수 있습니다. 아직 목표 점수에 도달한 사람이 없으면 방장이 같은 게임의 다음 판을 시작합니다.

라이어가 이기면 라이어에게 1점, 시민이 이기면 이번 판에 참여한 시민 각자에게 1점이 쌓입니다. 관전하거나 판을 중단하면 점수가 오르지 않습니다. 같은 판에서 목표를 달성한 사람이 여럿이면 공동 우승입니다.

## OddBid 경매

각자 100코인과 비밀 임무 하나를 들고 다섯 물건의 경매에 참여합니다. 물건마다 25초 동안 5코인 단위로 입찰하며, 최고 입찰자가 코인을 지불하고 물건을 받습니다. 특정 물건을 모으는 임무라면 그 물건이 이번 판에 출품되지 않을 수도 있습니다.

다섯 경매가 끝나면 남은 코인, 낙찰품 가치, 달성한 임무 보너스를 더해 순위를 공개합니다. **경매 1위는 방 점수 1점을 얻으며, 공동 1위는 모두 1점씩 받습니다.** 목표가 3점이면 방 점수 3점에 도달할 때까지 같은 방에서 경매 판을 이어갈 수 있습니다.

## 눈치 넘버

3~6명이 10초 안에 1~6 중 하나를 비밀리에 고릅니다. 모두 고르거나 시간이 끝나면 1부터 차례로 선택한 사람의 이름을 공개합니다. 예를 들어 네 명이 1, 1, 2, 3을 골랐다면 혼자 고른 숫자 중 가장 작은 2가 이깁니다. 시간 안에 고르지 않으면 해당 라운드는 기권입니다.

한 판은 세 라운드입니다. 가장 많이 이긴 사람은 공동 1위까지 각각 방 점수 1점을 받습니다. 세 라운드 모두 승자가 없으면 점수 없이 다음 판을 시작할 수 있습니다.

## 같은 방에서 새 게임 시작하기

최종 결과가 나오면 방장은 **새 게임 선택**을 눌러 게임과 목표 점수를 정합니다. 시작을 누르면 같은 초대 링크와 참가자 명단으로 새 경기의 첫 판이 열립니다. 이번 경기 점수는 모두 0점에서 시작합니다. 참가자는 새로고침 없이 새 판에 합류하며, 경기 도중 다시 접속해도 점수가 유지됩니다.

**방 종합 순위**는 이 방의 모든 경기에서 얻은 점수를 합산합니다. 예를 들어 첫 경기에서 A가 3점, B가 0점을 얻고 다음 경기에서 A가 0점, B가 5점을 얻으면 종합 1위는 B(5점), 2위는 A(3점)입니다. 동점이면 공동 순위이고, 두 사람이 공동 1위라면 다음 사람은 3위입니다. 이전 경기 기록에서 각 경기의 목표와 우승자를 다시 확인할 수 있습니다.

## 선택 로그인과 내 전적

닉네임만으로 바로 플레이할 수 있습니다. 전적을 보관하려면 상단 **로그인**에서 이메일과 비밀번호로 가입·로그인하거나 **Google로 로그인**을 선택하세요. 이메일 확인을 사용하는 프로젝트에서는 가입한 브라우저로 확인 메일의 링크를 열면 로그인한 상태로 돌아옵니다.

**내 전적**에는 게임별 전체 경기 수·승·패와 최근 30경기의 종료 시각, 결과, 점수가 표시됩니다. 목표 3점인 라이어 경기에서 B가 단독으로 3점에 도달하면 로그인 참가자 B는 1승, 함께 플레이한 로그인 참가자 A는 1패입니다. 관전·중단만 한 사람에게는 패배가 쌓이지 않습니다. [전적 집계와 계정 귀속 기준](docs/supabase-auth-history.md)

## 저장소 구조

```text
apps/
  web/  Next.js 웹 화면
  api/  NestJS API 서버
```

Next.js는 화면과 초대 링크를 제공하고 NestJS가 방·참가자·게스트 세션을 관리합니다. 대기실은 약 2초마다 참가자 목록과 방 순위를 갱신합니다. API를 재시작하면 진행 중인 방과 방 안의 종합 순위는 사라집니다. Supabase Postgres에 저장된 개인 전적은 다시 로그인하면 확인할 수 있습니다.

## Supabase 프로젝트 연결

1. 새 프로젝트는 SQL Editor 또는 Supabase CLI로 [개인 전적 마이그레이션](supabase/migrations/20261211000100_account_match_results.sql)을 한 번 적용합니다. 이미 적용한 프로젝트는 기존 테이블과 전적을 그대로 사용합니다. 테이블, 외래 키, RLS 정책과 정산 함수의 변경은 `supabase/migrations`에서 관리하고, [Prisma 모델](apps/api/prisma/schema.prisma)은 그 테이블에 매핑합니다.
2. [웹 환경 예시](apps/web/.env.example)를 따라 `apps/web/.env.local`에 프로젝트 URL과 공개 키를 입력합니다. [API 환경 예시](apps/api/.env.example)를 따라 `apps/api/.env`에 같은 프로젝트의 URL·공개 키와 서버 전용 `DATABASE_URL`을 입력합니다. Supabase Dashboard의 **Connect → Session pooler**에서 포트 5432의 Postgres 연결 문자열을 복사하고 DB 비밀번호를 채웁니다. 비밀번호의 특수 문자는 URL 인코딩합니다. 호스팅 연결은 인증서와 호스트 이름을 검증하는 TLS(`sslmode=verify-full`)를 사용합니다. 프로젝트 CA가 필요하면 Dashboard에서 인증서를 받아 연결 문자열의 `sslrootcert`에 파일 경로를 지정합니다. API 설정을 바꾸면 API를 재시작합니다. [Prisma 연결 안내](https://supabase.com/docs/guides/database/prisma) · [Supabase TLS 안내](https://supabase.com/docs/guides/database/connecting-to-postgres#ssl)
3. Authentication의 Email 공급자와 가입 허용 여부를 설정합니다. URL Configuration의 Site URL은 실제 웹 주소로, Redirect URLs에는 웹의 `/auth/callback` 주소를 등록합니다. 로컬 개발 예시는 `http://127.0.0.1:3000/auth/callback`입니다. 실제 사용하는 호스트와 포트를 맞춥니다.
4. Google Cloud의 **Google Auth Platform → 클라이언트**에서 Supabase의 Google 공급자에 설정한 것과 같은 클라이언트 ID를 엽니다. **승인된 리디렉션 URI**에 이 프로젝트의 주소 `https://awyjiczxswxooovmhhhi.supabase.co/auth/v1/callback`을 등록합니다. Google이 `redirect_uri_mismatch`를 표시하면 이 항목이 요청의 콜백과 정확히 같은지 확인합니다. Supabase는 인증을 마친 뒤 3단계에서 등록한 웹의 `/auth/callback`으로 사용자를 보냅니다. [Supabase Google 로그인 가이드](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)

API용 DB 계정을 따로 만들었다면 조회를 위해 `authenticated` 역할로 전환할 수 있어야 하고, 정산을 위해 `public.record_match_results(jsonb)` 함수 실행 권한이 필요합니다.

NestJS는 정산한 계정별 결과를 먼저 API의 SQLite 대기열에 보관한 뒤 Postgres에 한 경기 단위로 전송합니다. 연결이 끊기면 재시도하며, API 재시작 시에도 같은 파일에서 전송을 이어갑니다. 기본 파일은 `apps/api/.data/history-outbox.sqlite`입니다. API 실행 위치나 컨테이너가 달라지는 환경에서는 `HISTORY_OUTBOX_PATH`를 프로젝트별 영구 볼륨의 절대 경로로 설정하세요.

## 로컬 실행

Node.js 24.15 이상(24.x)과 pnpm 12.18 기준입니다.

```bash
pnpm install
pnpm dev
```

- 웹: http://127.0.0.1:3000
- API 상태 확인: http://127.0.0.1:3001/health
- 한 앱만 실행: `pnpm dev:web` 또는 `pnpm dev:api`
- 검증: `pnpm typecheck` 및 `pnpm build`
- 방 API 통합 테스트: `pnpm --filter @next-round-call/api test`

Docker에서 로컬 Auth와 Postgres를 검증하려면 저장소 루트에서 `npx supabase start`를 실행합니다. `npx supabase status`에 표시되는 로컬 API URL, 공개 키, 비밀 키, DB URL을 각각 `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `DATABASE_URL` 셸 환경 변수에 설정하고 `pnpm --filter @next-round-call/api test:supabase`를 실행합니다. 비밀 키는 이 테스트의 임시 계정 생성·삭제에 사용합니다. 테스트는 실제 로컬 Auth와 Postgres에서 계정별 격리, 정산 재시도·재시작 복구, 최근 경기와 전체 집계를 확인합니다.

같은 컴퓨터에서 확인할 때는 방을 만든 뒤 초대 링크를 시크릿 창이나 다른 브라우저 프로필에서 여세요. 같은 프로필에서 새로고침하면 기존 닉네임으로 돌아옵니다.

같은 Wi-Fi의 휴대폰에서 확인하려면 API는 `pnpm dev:api`로 실행하세요. 다른 터미널에서 아래 예시 IP를 컴퓨터의 실제 Wi-Fi IP로 바꿔 웹을 실행한 뒤, 방장도 그 주소로 접속해 초대 링크를 복사하세요.

```bash
pnpm --filter @next-round-call/web exec next dev --hostname 192.168.1.10 --port 3000
```

## Codex 작업 기준

- [AGENTS.md](AGENTS.md): 코딩 규칙, 앱 경계, 작업 및 검증 절차
- [방 MVP 명세](docs/room-mvp.md): 첫 기능의 완료 기준
- `.codex/agents/`: 구현용 `coder`, 독립 검토용 `reviewer`
- `.agents/skills/`: 방·참가 흐름은 `$room-flow`, 로그인·개인 전적은 `$supabase-auth-history`, 변경 검증은 `$verify-workspace`

저장소 루트를 Codex에서 열고 아래처럼 시작할 수 있습니다.

> $supabase-auth-history 로그인한 참가자가 게임별 승패를 확인하는 기능을 구현해줘. $room-flow의 게스트 참가 동선을 유지하고 $verify-workspace로 검증해줘.
