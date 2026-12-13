# GitHub Actions로 EC2 API 배포

`main` 대상 PR에서 웹·API 타입 검사, 빌드, API 테스트를 실행한다. `main`에 병합되면 해당 커밋을 다시 검증하고, 성공한 커밋의 API를 Ubuntu EC2에 배포한다. 웹은 기존 Vercel Git 배포를 사용한다.

## 1. EC2를 Systems Manager에 연결

1. AWS 콘솔의 **IAM → 역할**에서 현재 EC2의 인스턴스 역할에 `AmazonSSMManagedInstanceCore` 정책을 연결한다. 역할이 없으면 신뢰하는 서비스로 **EC2**를 선택해 역할을 만든 뒤, **EC2 → 인스턴스 → 작업 → 보안 → IAM 역할 수정**에서 연결한다.
2. Ubuntu에서 `sudo snap services amazon-ssm-agent`로 에이전트 상태를 확인한다. Snap으로 설치한 에이전트가 중지된 경우 `sudo snap start --enable amazon-ssm-agent`로 시작한다. 설치 방식과 설치 명령은 [AWS의 Ubuntu SSM Agent 안내](https://docs.aws.amazon.com/systems-manager/latest/userguide/agent-install-ubuntu-64-snap.html)를 따른다.
3. EC2에서 해당 리전의 Systems Manager 엔드포인트로 HTTPS(443) 아웃바운드가 가능해야 한다. 같은 리전의 **Systems Manager → Fleet Manager**에서 인스턴스가 **Online**인지 확인한다. 배포 요청은 SSM Agent가 수신하므로 GitHub 러너를 위해 SSH 인바운드를 열 필요가 없다. [SSM 연결 확인](https://docs.aws.amazon.com/systems-manager/latest/userguide/troubleshooting-ssm-agent.html)

## 2. 현재 API를 배포용 실행 경로에 연결

EC2의 `ubuntu` 사용자로 다음을 실행한다. 현재 서비스는 `next-round-call-api.service`, 기존 저장소는 `/home/ubuntu/next-round-call`을 기준으로 한다. 설치된 Node 24.x는 24.15.0 이상, pnpm은 12.18.0을 사용한다.

```bash
cd /home/ubuntu/next-round-call
node --version
pnpm --version
GIT_TERMINAL_PROMPT=0 git ls-remote --exit-code origin refs/heads/main
test -r apps/api/dist/main.js && test -r apps/api/.env
```

위 명령이 성공하면 비대화식 배포에서도 같은 실행 파일을 사용하도록 연결한다. 이 저장소의 공개 HTTPS 주소는 `https://github.com/smw0807/next-round-call.git`이다.

```bash
deploy_dir=/home/ubuntu/next-round-call-deploy
mkdir -p "$deploy_dir/bin"
ln -sfn "$(command -v node)" "$deploy_dir/bin/node"
ln -sfn "$(command -v pnpm)" "$deploy_dir/bin/pnpm"
if [ ! -e "$deploy_dir/current" ] && [ ! -L "$deploy_dir/current" ]; then
  ln -s /home/ubuntu/next-round-call "$deploy_dir/current"
fi
test -r "$deploy_dir/current/apps/api/dist/main.js"
```

`sudo systemctl edit next-round-call-api.service`를 열고 다음 내용을 저장한다. 처음에는 `current`가 지금 실행 중인 버전을 가리킨다. 작업 디렉터리는 고정되어 기존 `apps/api/.env`와 상대경로로 지정한 운영 파일을 계속 읽는다. Supabase CA는 EC2에서 읽을 수 있는 기존 절대경로에 보관한다.

```ini
[Service]
WorkingDirectory=/home/ubuntu/next-round-call/apps/api
ExecStart=
ExecStart=/home/ubuntu/next-round-call-deploy/bin/node /home/ubuntu/next-round-call-deploy/current/apps/api/dist/main.js
```

```bash
sudo systemctl daemon-reload
sudo systemctl restart next-round-call-api.service
systemctl is-active next-round-call-api.service
curl -fsS --retry 5 --retry-all-errors --retry-delay 2 https://next-round-call.com/health
```

서비스가 `active`이고 응답이 `{"status":"ok"}`인지 확인한다. `nvm` 등으로 Node 설치 경로를 변경하면 `bin/node`와 `bin/pnpm` 링크도 새 경로에 연결한다.

## 3. GitHub Actions 전용 IAM 역할 생성

**IAM → 자격 증명 공급자**에 OpenID Connect 공급자 `https://token.actions.githubusercontent.com`과 대상(Audience) `sts.amazonaws.com`을 등록한다. 같은 공급자를 이미 등록했다면 재사용한다.

**IAM → 역할 → 역할 생성 → 사용자 지정 신뢰 정책**에서 다음 JSON을 사용한다. `AWS_ACCOUNT_ID`는 운영 AWS 계정의 12자리 ID로 바꾼다. 이 저장소에서 사용하는 OIDC 주체에는 소유자 ID와 저장소 ID가 포함된다. 신뢰 조건은 정확히 이 저장소의 `main`에만 일치한다. [GitHub OIDC 주체 형식](https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims)

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {
      "Federated": "arn:aws:iam::AWS_ACCOUNT_ID:oidc-provider/token.actions.githubusercontent.com"
    },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": "repo:smw0807@19834833/next-round-call@1491377371:ref:refs/heads/main"
      }
    }
  }]
}
```

역할 이름을 예를 들어 `next-round-call-github-deploy`로 지정한다. 생성한 역할의 **권한 → 권한 추가 → 인라인 정책 생성 → JSON**에 다음을 입력한다. `AWS_ACCOUNT_ID`와 `INSTANCE_ID`(예: `i-0123456789abcdef0`)를 바꾼다. 서울 외 리전을 쓰면 `ap-northeast-2`도 바꾼다.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "ssm:SendCommand",
      "Resource": [
        "arn:aws:ssm:ap-northeast-2::document/AWS-RunShellScript",
        "arn:aws:ec2:ap-northeast-2:AWS_ACCOUNT_ID:instance/INSTANCE_ID"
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

## 4. GitHub 저장소 변수 등록

서울 EC2를 사용하면 필수 변수는 두 개다. [이 저장소의 Actions 변수 설정](https://github.com/smw0807/next-round-call/settings/variables/actions)을 열고 **New repository variable**을 누른다. 아래 표의 한 행씩 **Name**과 **Value**를 입력하고 **Add variable**로 저장한다.

| Name에 그대로 입력 | Value에 입력할 값 |
| --- | --- |
| `AWS_DEPLOY_ROLE_ARN` | AWS 콘솔 **IAM → 역할 → 3단계에서 만든 GitHub 배포 역할 → 요약**에서 **ARN** 전체를 복사한다. 예시 형식은 `arn:aws:iam::123456789012:role/next-round-call-github-deploy`다. |
| `EC2_INSTANCE_ID` | AWS 콘솔 **EC2 → 인스턴스**에서 API가 실행 중인 Ubuntu 서버를 선택하고 **인스턴스 ID**를 복사한다. 예시 형식은 `i-0123456789abcdef0`이다. |
| `AWS_REGION` | 서울이면 이 행을 건너뛴다. 워크플로가 `ap-northeast-2`를 사용한다. 다른 리전이면 해당 EC2의 리전 코드를 입력한다. |

## 배포 결과 확인과 재시도

`main`에 병합한 뒤 GitHub **Actions**에서 해당 커밋의 검증과 배포 결과를 확인한다. EC2는 커밋 SHA를 별도 디렉터리에 받아 의존성을 설치하고 API를 빌드한다. 새 버전으로 전환한 뒤 로컬 API에서 `GET /health`와 `POST /guest-session`(204)을 확인한다. 게스트 세션 발급은 운영 DB에 미사용 세션 하나를 만들며 기존 보유 기간에 따라 만료된다.

빌드가 실패하면 현재 버전이 계속 실행된다. 전환한 버전의 재시작이나 상태 확인이 실패하면 직전 버전으로 되돌린다. AWS 설정·서버 환경을 수정한 뒤 **Actions → 실패한 main 실행 → Re-run failed jobs**에서 다시 실행할 수 있다. DB 스키마가 필요한 변경은 해당 API를 배포하기 전에 호환되는 Supabase SQL 마이그레이션을 기존 절차로 적용한다.
