# 다음판 콜?

친구를 링크로 초대해 여러 미니게임을 즐기고, 목표 점수에 먼저 도달하면 이기는 웹 파티게임입니다.

## 첫 번째 목표: 방 만들기와 참가

1. 방장이 방을 만들고 초대 링크를 복사합니다.
2. 친구가 링크를 열어 닉네임을 입력하면 같은 방에 들어옵니다.
3. 대기실에 접속한 사람만 참가자 목록에 표시됩니다. 같은 브라우저의 여러 탭은 한 명으로 보이며 마지막 대기실 탭을 닫으면 목록에서 사라집니다.
4. 새로고침해도 같은 참가자로 돌아옵니다.

서로 다른 두 휴대폰으로 초대부터 재입장까지 확인하는 것을 첫 번째 완료 기준으로 삼습니다.

## 이후 범위

- 간단한 미니게임 1~2개를 추가해 라운드 진행과 점수 누적을 검증합니다.
- 로그인 제공 방식, 팀전, 카카오톡 공유 버튼은 기본 흐름을 검증한 뒤 결정합니다.

## 저장소 구조

```text
apps/
  web/  Next.js 웹 화면
  api/  NestJS API 서버
```

Next.js는 화면과 초대 링크를 제공하고 NestJS가 방·참가자·게스트 세션을 관리합니다. 대기실은 약 2초마다 참가자 목록을 갱신합니다. 로컬 검증용 인메모리 저장이므로 API를 재시작하면 방과 참가자가 사라집니다.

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

같은 컴퓨터에서 확인할 때는 방을 만든 뒤 초대 링크를 시크릿 창이나 다른 브라우저 프로필에서 여세요. 같은 프로필에서 새로고침하면 기존 닉네임으로 돌아옵니다.

같은 Wi-Fi의 휴대폰에서 확인하려면 API는 `pnpm dev:api`로 실행하세요. 다른 터미널에서 아래 예시 IP를 컴퓨터의 실제 Wi-Fi IP로 바꿔 웹을 실행한 뒤, 방장도 그 주소로 접속해 초대 링크를 복사하세요.

```bash
pnpm --filter @next-round-call/web exec next dev --hostname 192.168.1.10 --port 3000
```

## Codex 작업 기준

- [AGENTS.md](AGENTS.md): 코딩 규칙, 앱 경계, 작업 및 검증 절차
- [방 MVP 명세](docs/room-mvp.md): 첫 기능의 완료 기준
- `.codex/agents/`: 구현용 `coder`, 독립 검토용 `reviewer`
- `.agents/skills/`: 방 기능 작업 `$room-flow`, 검증 작업 `$verify-workspace`

저장소 루트를 Codex에서 열고 아래처럼 시작할 수 있습니다.

> $room-flow 방 생성·초대·게스트 입장부터 구현해줘. room-mvp 명세 범위를 지키고 $verify-workspace로 확인해줘.
