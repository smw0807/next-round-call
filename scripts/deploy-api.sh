#!/usr/bin/env bash
set -euo pipefail

sha=${1:?배포할 커밋 SHA가 필요합니다.}
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "잘못된 커밋 SHA입니다." >&2; exit 1; }
repo="$HOME/next-round-call"
apiDir="$repo/apps/api"
deployDir="$HOME/next-round-call-deploy"
current="$deployDir/current"
releases="$deployDir/releases"
unit=next-round-call-api.service
export PATH="$deployDir/bin:$PATH" GIT_TERMINAL_PROMPT=0 CI=true

# 동시에 도착한 배포는 서버에서 순서대로 처리한다. 실행 중인 빌드도 기존 API와 분리한다.
cd "$repo"
mkdir -p "$releases"
exec 9>"$deployDir/deploy.lock"
flock -w 900 9

# main이 앞서가면 늦게 끝난 CI나 이전 실행 재시도가 운영 버전을 되돌리지 않도록 한다.
isLatestMain() {
  git fetch --quiet --no-tags origin '+refs/heads/main:refs/deploy/api-main' || exit 1
  [[ "$(git rev-parse --verify refs/deploy/api-main)" == "$sha" ]]
}

if ! isLatestMain; then
  echo "main이 갱신되어 $sha 배포를 건너뜁니다."
  exit 0
fi
if [[ ! -L "$current" || ! -f "$current/apps/api/dist/main.js" || ! -r "$apiDir/.env" ]] ||
   [[ "$(systemctl show "$unit" -p WorkingDirectory --value)" != "$apiDir" ]] ||
   ! systemctl show "$unit" -p ExecStart --value | grep -Fq -- "$current/apps/api/dist/main.js"; then
  echo "운영 작업 디렉터리, .env, current 링크와 systemd 설정을 확인하세요 (docs/api-deployment.md)." >&2
  exit 1
fi
previous=$(readlink -f "$current")
port=$(node --env-file="$apiDir/.env" -e '
  if (!process.env.DATABASE_URL) { console.error("운영 DATABASE_URL이 비어 있습니다."); process.exit(1); }
  const port = Number(process.env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) process.exit(1);
  console.log(port);
')
baseUrl="http://127.0.0.1:$port"
release=$(mktemp -d "$releases/$sha.XXXXXX")

# 같은 파일 시스템에서 심볼릭 링크를 원자적으로 교체한다.
switchRelease() {
  ln -sfnT -- "$1" "$deployDir/current.next" || return 1
  mv -Tf -- "$deployDir/current.next" "$current"
}

# 초기화가 끝난 단일 API에서 HTTP 응답과 실제 세션 저장을 순서대로 확인한다.
checkApi() {
  local attempt status
  for ((attempt=0; attempt<30; attempt++)); do
    if systemctl is-active --quiet "$unit" &&
       [[ "$(curl -s --max-time 2 -o /dev/null -w '%{http_code}' "$baseUrl/health")" == 200 ]]; then
      status=$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' -X POST "$baseUrl/guest-session") || return 1
      echo "GET /health 200, POST /guest-session $status"
      [[ "$status" == 204 ]]
      return
    fi
    sleep 1
  done
  echo "API 시작을 확인할 수 없습니다." >&2
  return 1
}

# 재시작이나 확인에 실패하면 직전 실행 경로와 프로세스를 함께 복구한다.
finish() {
  local status=$?
  trap - EXIT INT TERM
  if ((status != 0)) && [[ "$(readlink -f "$current")" == "$release" ]]; then
    echo "배포 실패. 이전 버전으로 복구합니다." >&2
    if ! { switchRelease "$previous" && sudo -n systemctl restart "$unit" && checkApi; }; then
      echo "이전 버전의 복구 상태를 EC2에서 확인하세요." >&2
    fi
  fi
  if [[ "$(readlink -f "$current")" != "$release" ]]; then
    rm -rf -- "$release"
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

git archive "$sha" | tar -x -C "$release"
(
  cd "$release"
  pnpm --filter @next-round-call/api install --frozen-lockfile
  pnpm --filter @next-round-call/api build
)
[[ -f "$release/apps/api/dist/main.js" ]]
if ! isLatestMain; then
  echo "빌드 중 main이 갱신되어 $sha 배포를 건너뜁니다."
  exit 0
fi
switchRelease "$release"
sudo -n systemctl restart "$unit"
checkApi
echo "API 배포 완료: $sha"

# 이 스크립트가 만든 릴리스 중 현재 버전과 직전 버전만 보관한다.
for candidate in "$releases"/*; do
  [[ -d "$candidate" && "${candidate##*/}" =~ ^[0-9a-f]{40}\.[[:alnum:]]{6}$ ]] || continue
  [[ "$candidate" != "$release" && "$candidate" != "$previous" ]] || continue
  rm -rf -- "$candidate" || echo "이전 릴리스 정리 실패: $candidate" >&2
done
