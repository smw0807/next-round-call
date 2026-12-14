# 웹과 API 배포

| 대상 | 배포 경로 | 배포 결과를 확인할 곳 |
| --- | --- | --- |
| 웹 | Vercel의 Git 연동, `main` → Production | 배포된 커밋과 [운영 웹](https://www.next-round-call.com/) |
| API | GitHub Actions → AWS Systems Manager(SSM) → Ubuntu EC2의 systemd 서비스 | Actions의 **Deploy API** 실행 결과와 [API 상태](https://next-round-call.com/health) |

`main` 대상 PR에서 [CI](../.github/workflows/ci.yml)가 타입 검사, 웹·API 빌드, API 테스트를 실행한다. `main`에 push되면 [API 배포 워크플로](../.github/workflows/deploy-api.yml)가 해당 커밋을 다시 검증하고 EC2 배포를 시작한다. DB 스키마가 바뀌면 새 API와 호환되는 [SQL 마이그레이션](../supabase/migrations)을 먼저 적용한다.

## 웹 운영 반영 확인

Vercel 프로젝트의 Root Directory는 `apps/web`, Production Branch는 `main`이다. 웹의 `API_ORIGIN`은 NestJS의 HTTPS 주소를 가리킨다. 다른 도메인에서 호스팅할 때는 `SITE_ORIGIN`을 공개 웹 주소로 설정하고 다시 빌드한다. [개발 환경 변수](development.md#로그인과-db-연결)

1. **Deployments**에서 Production 배포의 소스 커밋이 배포하려는 `main` SHA와 일치하는지 확인한다. Preview에만 해당 SHA가 있으면 프로젝트에서 그 커밋으로 Production 배포를 만든다. [Vercel 배포 안내](https://vercel.com/docs/deployments)
2. 빌드가 Ready가 되면 운영 도메인이 그 배포에 연결됐는지 확인한다. 운영 메인의 HTML에는 검색 제목·설명과 웹 대표 URL이 있고, 초대 링크에는 해당 방의 OG URL, 초대 문구, 공통 이미지와 `noindex`가 있다. 카카오톡 크롤러의 사용자 에이전트로도 최초 HTML의 `<head>`에서 읽을 수 있다.
3. 운영 도메인의 [공유 이미지](https://www.next-round-call.com/share/next-round-call.jpg)와 [파비콘](https://www.next-round-call.com/favicon.ico)이 각각 JPEG와 ICO를 HTTP 200으로 반환하는지 확인한다.
4. `curl -sSI 'https://next-round-call.com/?from=link'`의 상태는 308이고 `Location`은 `https://www.next-round-call.com/?from=link`여야 한다. 이 경로는 EC2의 NestJS가 처리하므로 Nginx의 HTTPS 프록시는 원래 호스트를 전달해야 한다(`proxy_set_header Host $host;`). 같은 호스트의 `/health`는 계속 200을 반환한다.

### 검색·광고 서비스 소유 확인

웹 배포 후 메인 페이지의 원본 HTML `<head>`에서 `naver-site-verification`과 `google-adsense-account`를 확인한다. 애드센스 게시자 ID를 바꾸면 [메인 메타 태그](../apps/web/app/page.tsx)와 [ads.txt](../apps/web/public/ads.txt)를 함께 갱신한다.

HTTPS의 `next-round-call.com/ads.txt`는 API가 `https://www.next-round-call.com/ads.txt`로 301 응답한다. EC2의 Nginx는 기본 도메인의 HTTP 요청을 80번 포트의 기본 서버에서 받는다. 그 서버의 `location = /ads.txt`에서 호스트를 확인하고, 다른 호스트는 기존 정적 파일 조회 규칙을 따른다.

```nginx
location = /ads.txt {
    if ($host = next-round-call.com) {
        return 301 https://www.next-round-call.com/ads.txt;
    }
    try_files $uri $uri/ =404;
}
```

Nginx 설정을 바꿨다면 `sudo nginx -t && sudo systemctl reload nginx`로 적용한다. 배포 후 `curl -fsSL http://next-round-call.com/ads.txt`와 `curl -fsSL https://next-round-call.com/ads.txt`가 모두 같은 게시자 정보를 반환하는지 확인한다. [Google의 ads.txt 크롤링 안내](https://support.google.com/adsense/answer/7679060?hl=ko)

## EC2 준비

아래는 이미 API를 실행하는 Ubuntu 서버를 자동 배포에 연결하는 절차다. [배포 스크립트](../scripts/deploy-api.sh)는 `ubuntu` 사용자의 홈에 있는 `next-round-call` 체크아웃과 `next-round-call-api.service`를 사용한다. Node.js 24.x(24.15.0 이상), pnpm 12.18.0, 빌드된 API와 `apps/api/.env`가 필요하다.

1. 인스턴스 역할에 `AmazonSSMManagedInstanceCore`를 연결한다. EC2에서 SSM 엔드포인트로 HTTPS 연결이 가능하고, Systems Manager의 **Fleet Manager**에서 인스턴스가 **Online**인지 확인한다. Ubuntu에서 snap으로 설치한 에이전트는 `sudo snap services amazon-ssm-agent`로 확인한다. [AWS SSM Agent 안내](https://docs.aws.amazon.com/systems-manager/latest/userguide/agent-install-ubuntu-64-snap.html)
2. `ubuntu`로 아래 명령을 실행한다. 공개 저장소를 비대화식으로 읽을 수 있는지 확인하고, 첫 릴리스의 `current`는 이미 실행 중인 버전에 연결한다.

```bash
cd /home/ubuntu/next-round-call
node --version
pnpm --version
GIT_TERMINAL_PROMPT=0 git ls-remote --exit-code origin refs/heads/main
test -r apps/api/dist/main.js && test -r apps/api/.env

deploy_dir=/home/ubuntu/next-round-call-deploy
mkdir -p "$deploy_dir/bin"
ln -sfn "$(command -v node)" "$deploy_dir/bin/node"
ln -sfn "$(command -v pnpm)" "$deploy_dir/bin/pnpm"
if [ ! -e "$deploy_dir/current" ] && [ ! -L "$deploy_dir/current" ]; then
  ln -s /home/ubuntu/next-round-call "$deploy_dir/current"
fi
test -r "$deploy_dir/current/apps/api/dist/main.js"
```

3. `sudo systemctl edit next-round-call-api.service`로 아래 설정을 저장한다. 작업 디렉터리를 고정해 기존 API의 `.env`와 SQLite 대기열 경로를 유지하고, 실행할 코드만 `current`로 선택한다. 운영 `.env`에는 `DATABASE_URL`이 필요하다. 별도 CA 인증서를 쓰면 API가 읽을 수 있는 절대경로로 지정한다.

```ini
[Service]
WorkingDirectory=/home/ubuntu/next-round-call/apps/api
ExecStart=
ExecStart=/home/ubuntu/next-round-call-deploy/bin/node /home/ubuntu/next-round-call-deploy/current/apps/api/dist/main.js
```

4. 서비스 설정을 적용한 뒤 `active`와 `{"status":"ok"}`를 확인한다. Node나 pnpm의 설치 경로가 바뀌면 앞서 만든 실행 파일 링크도 갱신한다.

```bash
sudo systemctl daemon-reload
sudo systemctl restart next-round-call-api.service
systemctl is-active next-round-call-api.service
curl -fsS --retry 5 --retry-all-errors --retry-delay 2 https://next-round-call.com/health
```

## GitHub Actions 배포 권한

AWS IAM에 GitHub OIDC 공급자 `https://token.actions.githubusercontent.com`, 대상(Audience) `sts.amazonaws.com`을 등록한다. 배포 역할의 신뢰 정책은 **해당 저장소의 main**으로 제한한다. 아래 예시는 ID가 포함된 GitHub OIDC 주체 형식이다. 자리표시자는 사용하는 저장소와 AWS 계정 값으로 바꾸고, `sub`는 저장소에 적용된 주체 형식과 일치시킨다. [GitHub OIDC 주체 형식](https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims)

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {
      "Federated": "arn:aws:iam::<AWS_ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com"
    },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": "repo:<OWNER>@<OWNER_ID>/<REPO>@<REPO_ID>:ref:refs/heads/main"
      }
    }
  }]
}
```

이 역할에 다음 권한을 부여한다. `REGION`, `AWS_ACCOUNT_ID`, `INSTANCE_ID`에는 실제 대상 값을 사용한다.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "ssm:SendCommand",
      "Resource": [
        "arn:aws:ssm:<REGION>::document/AWS-RunShellScript",
        "arn:aws:ec2:<REGION>:<AWS_ACCOUNT_ID>:instance/<INSTANCE_ID>"
      ]
    },
    {
      "Effect": "Allow",
      "Action": "ssm:GetCommandInvocation",
      "Resource": "*"
    }
  ]
}
```

GitHub 저장소의 **Settings → Secrets and variables → Actions → Variables**에서 아래 값을 등록한다.

| 변수 | 값 |
| --- | --- |
| `AWS_DEPLOY_ROLE_ARN` | 위에서 만든 배포 역할의 ARN |
| `EC2_INSTANCE_ID` | API 서버의 EC2 인스턴스 ID |
| `AWS_REGION` | 대상 리전. 생략 시 `ap-northeast-2` |

## API 배포 실패와 재시도

배포 스크립트는 커밋을 별도의 릴리스 디렉터리에서 빌드한다. 빌드 전과 전환 직전에 원격 `main`의 SHA를 확인하므로 먼저 시작한 작업이 새 버전을 덮어쓰지 않는다. 전환 후 `GET /health`가 200이고 `POST /guest-session`이 204인지 확인한다. 후자는 운영 DB에 게스트 식별자 한 개를 생성하며 미사용 상태로 24시간 뒤 만료된다.

빌드 실패 시 기존 프로세스가 계속 서비스한다. 전환 후 재시작이나 검증이 실패하면 스크립트가 직전 릴리스로 복구를 시도한다. Actions 로그에서 SSM 명령 결과와 복구 성공 여부를 확인한다. 설정을 수정한 뒤 최신 `main`의 실패한 실행에서 **Re-run failed jobs**를 선택한다.
