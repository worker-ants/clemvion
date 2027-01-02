# Kubernetes Manifests

Clemvion 의 k8s 배포 매니페스트입니다. **Kustomize** 기반으로, 공통 base 와 환경별 overlay (`local`, `staging`, `prod`) 로 구성됩니다.

## 구조

```
k8s/
├── base/                       # 환경 공통 리소스
│   ├── kustomization.yaml
│   ├── namespace.yaml
│   ├── configmap.yaml          # backend-config, frontend-config (비-비밀 env)
│   ├── secret.example.yaml     # 키 스키마만 (실 값 X — SealedSecret 등으로 교체)
│   ├── migrate-job.yaml        # Flyway DB migration Job (ArgoCD PreSync hook)
│   ├── backend-deployment.yaml
│   ├── backend-service.yaml
│   ├── frontend-deployment.yaml
│   ├── frontend-service.yaml
│   └── ingress.yaml            # HAProxy Ingress (codebase/frontend/backend host 분리, 두 Ingress 리소스)
└── overlays/
    ├── local/                  # docker-desktop / kind / minikube
    │   ├── kustomization.yaml
    │   ├── infra-postgres.yaml # in-cluster Postgres (StatefulSet)
    │   ├── infra-redis.yaml
    │   ├── infra-minio.yaml
    │   ├── secret.yaml         # dev seed 값 (commit OK)
    │   └── configmap-patch.yaml
    ├── staging/
    │   └── kustomization.yaml  # 외부 RDS/ElastiCache/S3 endpoint patch
    └── prod/
        └── kustomization.yaml
```

## 사용법

### 로컬 (docker-desktop / kind / minikube)

```bash
# 이미지 빌드 (repo 루트에서). frontend 이미지는 동봉 웹채팅 위젯을 builder 스테이지에서 자급 빌드한다(§6 "동봉 위젯" 안내 참고).
docker build -f codebase/backend/Dockerfile             -t clemvion/backend:latest  .
docker build -f codebase/frontend/Dockerfile            -t clemvion/frontend:latest .
docker build -f codebase/backend/migrations/Dockerfile  -t clemvion/migrate:latest  .

# 로컬 클러스터로 이미지 로드 (kind 예시)
kind load docker-image clemvion/backend:latest clemvion/frontend:latest clemvion/migrate:latest

# 적용
kubectl apply -k k8s/overlays/local

# 접속 (port-forward)
kubectl -n clemvion port-forward svc/frontend 3000:3000 &
kubectl -n clemvion port-forward svc/backend  3011:3011 &
```

브라우저: http://localhost:3000

### Staging / Prod

1. **이미지 빌드 & 푸시** — CI 에서 환경별 태그 (`staging`, `prod`) 로 레지스트리 푸시.
2. **Secret 생성** — SealedSecrets / external-secrets-operator 로 `backend-secret` 을 동등 namespace 에 생성. 키 목록은 `base/secret.example.yaml` 참고.
3. **endpoint 교정** — `overlays/<env>/kustomization.yaml` 의 `REPLACE_ME` placeholder 를 실 RDS / ElastiCache / S3 endpoint 로 교체.
4. **Ingress host 설정** — 동일 파일의 frontend / backend 두 host placeholder 를 실 도메인으로 교체. TLS Secret (`clemvion-frontend-tls`, `clemvion-backend-tls`) 은 cert-manager 등으로 별도 발급.
5. **적용**

```bash
kubectl apply -k k8s/overlays/staging
# 또는 ArgoCD Application 의 path 를 k8s/overlays/staging 으로 지정
```

### 기존 클러스터 업그레이드 (`idea-workflow` → `clemvion` 전환)

이전 버전 매니페스트가 적용된 클러스터에 본 매니페스트를 그대로 `apply` 하면 다음 세 가지가 동시에 깨집니다. **반드시 아래 순서를 선행**하세요.

| # | 항목 | 이유 | 선행 조치 |
| --- | --- | --- | --- |
| 1 | **DB 이름** | `DB_DATABASE` 가 `idea_workflow` → `workflow` 로 바뀜 (docker-compose 와 정합). backend·migrate Job 모두 즉시 연결 실패. | DB 에서 `ALTER DATABASE idea_workflow RENAME TO workflow;` 선행. 또는 overlay patch 로 `DB_DATABASE: idea_workflow` 를 한 차례 유지하다가 별도 마이그레이션으로 전환. |
| 2 | **Deployment selector** | `spec.selector.matchLabels.app.kubernetes.io/name` 은 immutable 필드. 라벨이 `idea-workflow` → `clemvion` 으로 바뀌어 `kubectl apply` 가 거부됩니다. | `kubectl -n idea-workflow delete deployment backend frontend` 선행 후 `apply -k`. ArgoCD 사용 시 Application 에 `Replace=true` sync option. (다운타임 발생) |
| 3 | **TLS Secret** | Ingress 가 `clemvion-{frontend,backend}-tls` 를 참조. 기존 Secret 은 `idea-workflow-…-tls` 라 매칭 실패. | 기존 Secret 을 `kubectl get secret idea-workflow-frontend-tls -o yaml \| sed 's/idea-workflow-/clemvion-/g' \| kubectl apply -f -` 로 복사하거나, cert-manager `Certificate` CR 의 `secretName` 을 선행 갱신. |

배포 검증 후 정리:

```bash
# 구 Ingress·namespace 정리 (PVC 등 stateful 자원이 남아있다면 이전 후 삭제)
kubectl delete ingress idea-workflow-frontend idea-workflow-backend -n idea-workflow
kubectl delete namespace idea-workflow
```

OTEL 대시보드·알람의 서비스명 필터도 `idea-workflow-backend` → `clemvion-backend` 로 동시 갱신해야 히스토리가 끊기지 않습니다. CI 파이프라인의 `kustomize edit set image …` 인자도 `clemvion/*` 로 함께 갱신.

> 신규 클러스터에서 처음 배포한다면 위 절차는 모두 불필요합니다.

## 주요 설계 결정

### 매니페스트 형식 — Kustomize
Helm 보다 가볍고 kubectl 네이티브. CRD 도입 없이 patch 기반 환경 분리.

### Stateful 의존성 — 외부 관리형 가정
`overlays/local` 만 in-cluster Postgres/Redis/MinIO 를 띄움. staging/prod 는 RDS / ElastiCache / S3 등을 사용한다는 전제로 endpoint 만 ConfigMap 에서 교정. 관리형 PostgreSQL 은 15 이상이어야 한다(마이그레이션 V134 가 15 미만이면 스키마를 바꾸기 전에 멈춘다).

### Secret — SealedSecrets 가정
`base/secret.example.yaml` 은 키 스키마(=어떤 키들이 필요한지) 만 정의한 placeholder. 실 환경에서는 동일 이름의 `Secret` 을 별도로 생성:
- **SealedSecrets**: `kubeseal < secret.yaml > sealedsecret.yaml` 후 commit, 클러스터의 controller 가 복호화.
- **external-secrets-operator**: `ExternalSecret` CR 이 Vault/AWS SM 에서 가져와 동기화.

### Migration Job — ArgoCD PreSync hook
`base/migrate-job.yaml` 은 ArgoCD 동기화 시 backend Deployment 이전에 실행되도록 `argocd.argoproj.io/hook: PreSync`, `sync-wave: -5` 가 설정됨. ArgoCD 가 아닌 환경에서는 해당 annotation 무시되며, 일반 Job 으로 동작 (재적용 시 기존 Job 삭제 필요).

### Ingress — HAProxy
`ingressClassName: haproxy`. 두 종류 컨트롤러 (`haproxytech/kubernetes-ingress`, `jcmoraisjr/haproxy-ingress`) 는 annotation prefix 가 다르므로 `base/ingress.yaml` 상단 주석 참고.

frontend / backend 는 **host 단위로 분리**되어 두 개의 Ingress 리소스 (`clemvion-frontend`, `clemvion-backend`) 로 구성. 각 host 는 `/` (Prefix) 전체가 해당 서비스로 매핑되며, `/api`·`/socket.io`·`/docs` 는 backend host 에서 동일하게 노출됩니다. WebSocket(`/socket.io`) 의 `timeout-tunnel: 1h` annotation 은 backend Ingress 에만 적용.

### NEXT_PUBLIC_* — build-time 인라인
client bundle 에 인라인되는 한계상 환경별 이미지 빌드. `codebase/frontend/Dockerfile` 의 `--build-arg` 참고. 단일 이미지로 staging/prod 를 모두 커버하려면 같은 도메인 정책을 채택하거나 runtime-injection 패턴 (별도 작업) 도입 필요.

### Pod Security
- `runAsNonRoot: true`, `runAsUser: 1000` (`node` 유저, Dockerfile 과 일치).
- `readOnlyRootFilesystem: true` + `/tmp` 는 emptyDir.
- `capabilities.drop: ["ALL"]`, `allowPrivilegeEscalation: false`.

### 안전 종료 유예 시간

backend 는 SIGTERM 을 받으면 새 실행을 503 으로 거절하고, 진행 중 실행을 `SIGTERM_GRACE_MS` 동안 기다린 뒤 남은 것을 `SERVER_INTERRUPTED` 로 마감한다(spec CLE-EXEC-RECOVERY 「안전 종료」). k8s 는 `terminationGracePeriodSeconds` 가 지나면 SIGKILL 을 보내므로 이 값이 유예 시간보다 짧으면 마감 전에 프로세스가 죽는다. k8s 기본값 30초는 백엔드 기본 유예 30초와 같아서 여유가 없다.

그래서 두 값을 다음 공식으로 맞춘다. 5초는 readiness drain 여유다.

```text
terminationGracePeriodSeconds = ceil(SIGTERM_GRACE_MS / 1000) + 5
```

| 위치 | 키 | base 값 |
| --- | --- | --- |
| `base/configmap.yaml` (`backend-config`) | `SIGTERM_GRACE_MS` | `"30000"` |
| `base/backend-deployment.yaml` (`backend` pod spec) | `terminationGracePeriodSeconds` | `35` |

환경마다 유예 시간을 바꾸려면 overlay 에서 **두 값을 함께** 바꾼다. 예를 들어 60초로 늘리면 다음과 같다.

```yaml
patches:
  - patch: |
      - op: replace
        path: /data/SIGTERM_GRACE_MS
        value: "60000"
    target:
      kind: ConfigMap
      name: backend-config
  - patch: |
      - op: replace
        path: /spec/template/spec/terminationGracePeriodSeconds
        value: 65
    target:
      kind: Deployment
      name: backend
```

`.claude/tests/test_k8s_termination_grace_parity.py` 가 base 와 각 overlay 에서 실제로 적용되는 두 값이 공식을 지키는지 본다. overlay 가 한쪽만 바꾸거나 테스트가 읽지 못하는 형태로 바꾸면 실패한다.

### Access log — Cafe24 install_token 마스킹 (운영 ops, A-2)

Cafe24 Private 앱 설치 진입점 `GET /api/3rd-party/cafe24/install/:installToken` 은 capability-token 성격의 `install_token`(16바이트 base64url, 22자) 을 **URL path segment 에 노출**한다. ingress/LB 가 전체 request URI 를 access log 에 남기면 토큰이 로그에 영속화되어, 로그 열람 권한자에게 토큰이 노출될 수 있다 (spec [`4-cafe24.md §9.8`](../spec/4-nodes/4-integration/4-cafe24.md) / 통합 화면 Rationale "CAFE24_INSTALL_INVALID_TOKEN(404) 의 보안 전제" 의 위험 벡터).

> **앱 코드는 이미 다층 방어를 갖춘다** (HMAC 검증 + ±5분 timestamp 윈도우 + Redis nonce replay 방지 + A-3 실패 페널티 rate limiting). 본 항목은 **그 위의 로그-위생 defense-in-depth** 로, 코드 변경 없이 **인프라(ingress) 레벨에서 처리**한다 (결정 2026-06-02).

**적용 가이드 (HAProxy Ingress 기준):**

- access log 의 install path 를 마스킹한다. HAProxy 는 커스텀 `log-format` 에서 capture 한 path 를 정규식 치환할 수 있다 — 예: `http-request set-var(txn.path) path`, 이어서 `/api/3rd-party/cafe24/install/<token>` 의 token 세그먼트를 `:masked` 로 치환한 변수를 로그 포맷에 사용 (`%{+Q}[var(txn.masked_path)]`). 컨트롤러(`haproxytech` vs `jcmoraisjr`)별 `configmap`/`backend-config-snippet` annotation 위치는 `base/ingress.yaml` 상단 주석 참고.
- 또는 해당 path 만 access log 레벨을 낮추거나(`option dontlog-normal` 범위 조정) 제외한다.
- 향후 클라우드 LB(ALB/GCLB) 전환 시에도 동일 원칙 적용: install path 의 path-segment 를 로그에서 마스킹하거나 query 화하지 않는 한 token 이 남는다.

**대안 (미채택):** install_token 을 path → query parameter 로 이동하면 일부 LB 의 기본 로그가 query 를 생략해 노출이 줄지만, Cafe24 App URL 100자 한도(spec §9.2 Rationale)·HMAC 메시지 구성·App URL 등록 UX 에 영향을 주므로 **앱 변경 없이 로그 마스킹** 으로 해결한다.

> 트래킹: NERV Task(옛 plan `cafe24-backlog-residual.md` A-2, git 이력).

## Placeholder 체크리스트 (배포 전 필수 교체)

본 매니페스트는 환경 무관하게 commit 가능한 형태이므로, 실 클러스터에 적용하기 전 다음 placeholder 들을 환경에 맞게 교체해야 합니다. (`local` overlay 는 placeholder 없이 그대로 동작.)

### 1. 이미지 레지스트리

`base/kustomization.yaml` 의 `images:` 섹션 또는 overlay 의 `images:` 섹션에서 실 레지스트리 경로로 교체.

```yaml
# 예: ECR 사용 시
images:
  - name: clemvion/backend
    newName: 123456789.dkr.ecr.us-east-1.amazonaws.com/clemvion-backend
    newTag: <git-sha 또는 semver>
```

CI 파이프라인에서는 `kustomize edit set image clemvion/backend=<registry>/<repo>:<tag>` 를 사용해 자동 갱신.

### 2. Secret 실 값

`base/secret.example.yaml` 의 `stringData` 키들이 모두 `REPLACE_ME` placeholder. 실 환경에서는 동일 이름 (`backend-secret`) 의 Secret 을 별도로 공급:

| 키 | 비고 |
| -- | ---- |
| `DB_USERNAME`, `DB_PASSWORD` | 외부 DB 자격증명 |
| `JWT_SECRET` | 32 byte 이상 랜덤 |
| `INTERACTION_JWT_SECRET` | 선택. 외부 인터랙션 토큰(`iext_*`)의 서명 비밀. 키를 두지 않으면 `JWT_SECRET` 으로 서명한다. `JWT_SECRET` 으로 서명하려면 변수 자체를 지운다(빈 값으로 두면 기동하지 않는다). 키를 두면 `NODE_ENV=production` 은 빈 값 · 공백뿐인 값 · 예시값 · 앞뒤 공백을 뗀 길이 32자 미만이면 기동하지 않는다. 바꾸면 이미 발급한 `iext_*` 토큰이 모두 무효가 된다 |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | IAM 사용자 / MinIO 루트 |
| `ENCRYPTION_KEY` | 정확히 32 byte hex (= 64 hex char). `NODE_ENV=production` 은 미설정이거나 예시값(`REPLACE_ME_32_BYTE_HEX` 등)이면 기동하지 않는다 |
| `INTEGRATION_ENCRYPTION_KEY` | 임의 길이, SHA-256 으로 파생됨. `NODE_ENV=production` 은 미설정이거나 예시값(`REPLACE_ME` 등)이면 기동하지 않는다. 바꾸면 기존 암호문을 읽지 못한다 |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_SECURE`, `MAIL_USER`, `MAIL_PASS` | `MAIL_TRANSPORT=smtp` 일 때만 |
| `MAIL_REQUIRE_TLS` | 비우면 STARTTLS 를 강제한다(`MAIL_SECURE` 가 `true` 가 아닐 때). STARTTLS 를 지원하지 않는 SMTP 서버만 `false` |
| `GOOGLE_*`, `GITHUB_*`, `SLACK_*` | OAuth 사용 시 |

권장 공급 방식:
- **SealedSecrets** — `kubeseal` 로 봉인된 매니페스트를 commit, 클러스터 controller 가 복호화.
- **external-secrets-operator** — `ExternalSecret` CR 이 Vault / AWS Secrets Manager / GCP SM 에서 동기화.
- 둘 다 `base/secret.example.yaml` 을 동기화 대상에서 제외 (Argo `.argocd-source.yaml` 의 exclude 또는 kustomize `patches` 로 삭제) 한 뒤 동등 이름의 봉인 매니페스트로 대체.

### 3. 외부 DB / Redis / S3 endpoint

`overlays/staging/kustomization.yaml`, `overlays/prod/kustomization.yaml` 의 다음 키:

| 키 | 현재 placeholder | 채울 값 예 |
| -- | --------------- | ---------- |
| `DB_HOST` | `REPLACE_ME.rds.amazonaws.com` | RDS endpoint |
| `REDIS_HOST` | `REPLACE_ME.cache.amazonaws.com` | ElastiCache 엔드포인트 |
| `S3_ENDPOINT` | `https://s3.us-east-1.amazonaws.com` | 리전 맞춰서 (그대로 두거나 자체 호스팅 endpoint) |
| `S3_PUBLIC_BASE_URL` | `https://cdn.example.com` | **브라우저가 도달하는** 주소. 아바타 이미지 URL 의 base 로, `S3_ENDPOINT` 가 내부 주소면 반드시 따로 준다. 추가로 `avatars/` 접두에 **익명 `GetObject` 만 허용하고 `ListBucket` 은 허용하지 않는** 버킷 정책이 필요하다 (키의 UUID 가 접근 통제라, 목록이 열리면 무의미해진다). 정책 예시·실측: `scripts/minio/README.md`. 없으면 업로드는 성공하고 **이미지만 403** 이다 |

DB/Redis 포트, S3 버킷·리전은 base ConfigMap 기본값 사용. 다르면 같은 patch 블록에 추가.

### 4. Ingress 호스트 & TLS

`overlays/staging|prod/kustomization.yaml` 의 host patch (frontend / backend 두 Ingress 각각):

| 대상 | 키 | 현재 placeholder (staging 예시) | 채울 값 |
| ---- | -- | ------------------------------ | ------- |
| `clemvion-frontend` | `/spec/rules/0/host`, `/spec/tls/0/hosts/0` | `app.staging.clemvion.example.com` | 실 frontend 도메인 |
| `clemvion-backend`  | `/spec/rules/0/host`, `/spec/tls/0/hosts/0` | `api.staging.clemvion.example.com` | 실 backend 도메인 |
| `clemvion-frontend` | `tls.secretName` (base) | `clemvion-frontend-tls` | cert-manager 가 발급한 frontend Secret 이름과 일치 |
| `clemvion-backend`  | `tls.secretName` (base) | `clemvion-backend-tls`  | cert-manager 가 발급한 backend Secret 이름과 일치 |

TLS Secret 자체는 cert-manager (`Certificate` CR) 또는 외부 발급 후 import 로 별도 생성. 두 host 를 wildcard 인증서 1장으로 커버하는 경우, 두 Ingress 의 `tls.secretName` 을 동일하게 patch.

### 5. HAProxy 컨트롤러 annotation

`base/ingress.yaml` 의 annotation 은 `haproxytech/kubernetes-ingress` (prefix `haproxy.org/`) 기준으로 작성. `jcmoraisjr/haproxy-ingress` 사용 시 같은 파일 주석에 표시된 대안 (`haproxy-ingress.github.io/...`) 으로 교체.

### 6. NEXT_PUBLIC_* — 환경별 frontend 이미지

`NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL` 은 build-time 에 client bundle 에 인라인됨 → staging / prod 별로 다른 이미지가 필요. CI 파이프라인 예:

```bash
docker build -f codebase/frontend/Dockerfile \
  --build-arg NEXT_PUBLIC_API_URL=https://api.staging.clemvion.example.com/api \
  --build-arg NEXT_PUBLIC_WS_URL=https://api.staging.clemvion.example.com \
  -t <registry>/clemvion-frontend:staging .
```

> **동봉 위젯(웹채팅)**: frontend Dockerfile 의 builder 스테이지가 `channel-web-chat`(위젯 SPA) + `@workflow/web-chat`
> (loader) 소스·deps 를 갖추고 `build:widget` 을 **이미지 내부에서 자급 실행**해 `codebase/frontend/public/_widget/web-chat/v1/`
> 를 생성·동봉한다(`COPY .../public` → standalone runner). 따라서 **`docker build` 만 하면 되고** 호스트/CI(Jenkins·GitHub
> Actions 등)에서 별도 `build:widget` 선행이 필요 없다 — 빌드 노드에 pnpm 이 없어도 무방. (SoT: `codebase/frontend/Dockerfile`
> 헤더 주석 · spec/7-channel-web-chat/0-architecture.md §4.1)

> **웹채팅 위젯 CORS (`WEB_CHAT_WIDGET_ORIGINS`)**: 프론트(위젯 동봉 origin)와 API 를 **별도 도메인**으로 분리 배포하면
> (예: `app.example.com` ↔ `api.example.com`) 위젯→`/api/external/*`(SSE·토큰) 호출이 cross-origin 이 되므로, backend env
> **`WEB_CHAT_WIDGET_ORIGINS` 에 프론트 origin 을 콤마로 포함**해야 한다 — 미설정 시 라이브 미리보기·대화가 CORS 로 막힌다
> (`/api/hooks/*` 는 무제한이라 환영 메시지만 뜨고, `/api/external/*` SSE 이벤트는 수신 못 함). same-origin 단일 배포면
> 불필요. SoT: spec/7-channel-web-chat/4-security.md §2.

### 7. (옵셔널) 자원 / 스케일링

`base/*-deployment.yaml` 의 `resources` requests/limits 와 `replicas` 는 starter 값. 실 트래픽 측정 후 조정. HPA / KEDA 도입 시 `replicas` 는 minimum 으로만 사용.

### 8. (옵셔널) 외부 인터랙션 알림 웹훅의 DNS rebinding 방어 · 리다이렉트 · 재시도 지연

트리거의 알림 웹훅(트리거 본문의 `notification`)은 등록 URL 로 실행 이벤트를 POST 합니다. 배포 전에 아래 세 가지를 확인합니다.

**DNS rebinding 방어는 운영 환경(`NODE_ENV=production`)에서 기본으로 켜져 있습니다.** backend 환경 변수 `NOTIFICATION_ENFORCE_DNS_REBIND_GUARD` 가 정확히 `"0"` 일 때만 꺼집니다. `false` 등 다른 값은 켜진 것으로 봅니다. 운영 밖에서는 정확히 `"1"` 일 때만 켜집니다.

- 켜져 있으면 발송 직전마다 URL 의 호스트를 OS 해석기(`/etc/hosts` · 클러스터 DNS · 검색 도메인)로 조회합니다. 나온 IP 가 하나라도 사설 · loopback · 메타데이터 대역이면 보내지 않고 트리거의 `notificationHealth` 를 `degraded` 로 바꿉니다. 이 거부는 재시도하지 않습니다.
- 발송마다 DNS 조회가 하나 늘어 지연이 조금 커집니다. DNS 조회가 실패하면 막지 않고 보냅니다(fail-open).
- 같은 설정이 발송 연결도 지킵니다. 발송이 연결할 때 푼 주소를 같은 대역으로 다시 판정하고, 막힌 대역이면 보내지 않습니다(재시도하지 않고 `degraded`). 그래서 검사와 연결 사이에 DNS 응답이 바뀌어도 막힌 대역에는 닿지 않습니다.
- 꺼 두면 등록 때와 발송 때 URL 문자열 검사만 합니다. URL 에 직접 적은 사설 IP · loopback · 메타데이터 주소는 막지만, 호스트 이름이 사설 IP 로 풀리는 경우는 막지 못합니다. 등록 뒤 DNS 레코드를 바꾸는 DNS rebinding 도 여기에 들어갑니다.

이전 버전은 이 방어가 기본으로 꺼져 있었습니다. 사설 IP 로 풀리는 호스트 이름(클러스터 서비스 이름, 사내 DNS 이름 등)을 알림 URL 로 쓰던 트리거는 배포 직후부터 발송되지 않고 `degraded` 가 됩니다. 배포 뒤 아래 쿼리로 그런 트리거를 찾습니다. 발송이 한 번 시도된 뒤에야 보입니다.

```sql
SELECT id, workspace_id, notification_last_error
FROM trigger
WHERE notification_last_error LIKE 'DNS rebinding 차단:%';
```

내부 수신기에 알림을 보내야 하는 자체 설치 배포만 끕니다. backend ConfigMap(`base/configmap.yaml` 또는 overlay 의 patch)에 값을 넣고 backend 를 다시 롤아웃합니다. 끈 채로 기동하면 backend 가 `[SECURITY]` 경고 로그를 한 번 남깁니다.

```yaml
data:
  NOTIFICATION_ENFORCE_DNS_REBIND_GUARD: "0"
```

**리다이렉트는 따라가지 않습니다.** 설정으로 바꿀 수 없습니다. 알림 URL 이 3xx 로 답하면 발송 실패로 보고 다른 실패와 같은 간격으로 다시 보냅니다. 그래서 공개 호스트가 리다이렉트로 사설 · loopback · 메타데이터 주소를 가리켜도 그 주소로는 보내지 않습니다. 리다이렉트하는 URL 대신 최종 주소를 알림 URL 로 등록하게 안내합니다.

이전 버전은 리다이렉트를 따라갔으므로 이미 등록된 알림 URL 중 리다이렉트하는 것은 배포 직후 발송 실패로 바뀝니다. 등록할 때는 URL 문자열만 검사하고 응답을 확인하지 않아 배포 전에 미리 찾을 수 없습니다. 배포 뒤 `notification_last_error` 가 `HTTP 3` 으로 시작하는 트리거를 찾아 등록한 사용자에게 알림 URL 을 최종 주소로 바꾸게 안내합니다.

```sql
SELECT id, workspace_id, notification_last_error
FROM trigger
WHERE notification_last_error LIKE 'HTTP 3%';
```

이 쿼리는 모든 영향 트리거를 찾아 주지 못합니다.

- 마지막 시도까지 실패한 트리거만 보입니다. `notification_last_error` 는 재시도를 모두 쓴 뒤에 기록됩니다. 기본 설정은 첫 발송 약 85초 뒤, 최대 설정은 약 3.4시간 뒤입니다. 재시도가 끝나지 않았거나, 배포 뒤 이벤트가 한 번도 발송되지 않은 트리거는 보이지 않습니다. 배포하고 재시도 시간이 지난 뒤와 며칠 뒤에 한 번씩 다시 돌립니다.
- 값은 그 뒤 발송이 성공하거나 다른 이유로 실패하면 바뀝니다. 사용자가 알림 URL 을 고친 트리거는 다음 발송이 성공하면 목록에서 빠집니다.
- 301 · 302 · 303 은 전에도 POST 가 GET 으로 바뀌어 알림 본문이 가지 않았습니다. 다만 바뀐 GET 요청에도 `X-Clemvion-*` 헤더(서명 포함)는 갔을 수 있습니다. 본문까지 간 것은 307 · 308 입니다.

**재시도 간격에는 1시간 상한이 있습니다.** 2xx 가 아닌 응답이나 타임아웃(10초)이면 1초에서 4배씩 늘어나는 간격으로 다시 보냅니다. 간격 하나는 1시간을 넘지 않습니다. 트리거의 `retry.maxAttempts`(첫 시도 포함, 기본 5, 최대 10)에 따른 지연은 다음과 같습니다.

| `maxAttempts` | 재시도 간격(초) | 첫 시도부터 마지막 재시도까지 |
| -- | -- | -- |
| 5 (기본) | 1 · 4 · 16 · 64 | 85초 |
| 10 (최대) | 1 · 4 · 16 · 64 · 256 · 1024 · 3600 · 3600 · 3600 | 12,165초(약 3.4시간) |

받는 쪽 장애가 이보다 길면 그 이벤트는 더 보내지 않고 트리거의 `notificationHealth` 가 `degraded` 가 됩니다.

### 9. (옵셔널) 외부 인터랙션 SSE 의 Redis 사용량

외부 인터랙션 SSE 는 서버 인스턴스가 여러 대여도 이벤트와 재연결 replay 가 끊기지 않도록 Redis 를 씁니다. 큐(BullMQ)와 같은 Redis 라서 배포 전에 용량과 정책을 확인합니다.

- 서버 인스턴스는 **SSE 스트림으로 열릴 수 있는 실행**의 이벤트만 Redis 에 씁니다. 트리거로 시작한 실행과 실행 단위 토큰(`iext_*`)을 발급한 실행입니다. 에디터 수동 실행처럼 트리거도 토큰도 없는 실행은 쓰지 않습니다. 판정은 실행마다 첫 이벤트 때 DB 를 한 번 읽어 정합니다. 이벤트에 트리거 id 가 이미 붙어 있으면 읽지 않습니다. 이벤트 하나마다 `XADD` · `PEXPIRE` · `PUBLISH` 세 명령이 pipeline 하나로 나갑니다.
- 대상 실행마다 replay 버퍼 `eia:sse:buf:<executionId>`(Redis Stream)가 생깁니다. 항목은 대략 1000개까지 두고 마지막 이벤트 5분 뒤에 사라집니다. 직렬화한 이벤트가 64 KiB 를 넘으면 이벤트 대신 작은 생략 표시만 넣습니다. 이벤트 전체는 그 서버 인스턴스의 메모리에만 두고, 다른 서버 인스턴스의 구독자는 그 자리에서 `execution.replay_unavailable` 을 받습니다. 종료 이벤트(`execution.completed` · `failed` · `cancelled`)는 크기와 상관없이 그대로 넣습니다. 그래서 최대 사용량은 종료 이벤트를 빼면 **최근 5분 안에 이벤트를 낸 대상 실행 수 × 1000 × 64 KiB** 를 넘지 않습니다. 실제로는 이벤트 대부분이 이보다 훨씬 작습니다.
- 연결 상한 키 `eia:sse:subs:<executionId>` 는 TTL 이 45초이고 작습니다. 실시간 전달과 닫기 신호 채널(`eia:sse:live:*` · `eia:sse:close`)은 Pub/Sub 이라 Redis 에 저장되지 않습니다.
- Redis `maxmemory-policy` 는 `noeviction` 이어야 합니다(BullMQ 의 요구입니다). 이 저장소의 매니페스트는 `maxmemory` 와 `maxmemory-policy` 를 정하지 않습니다. 관리형 Redis(ElastiCache 등)는 파라미터 그룹에서 값을 확인하고, 위 최대 사용량을 더한 용량을 잡습니다.
- 서버 인스턴스의 Pub/Sub 구독 연결은 `CLIENT LIST` 에 `name=eia-sse-sub` 로 보입니다. 이 연결이 끊겼다가 다시 붙으면 서버 인스턴스는 열린 스트림마다 그 사이 놓친 이벤트를 replay 버퍼로 채웁니다. 채울 수 없으면 `execution.replay_unavailable` 을 보냅니다.
- Redis 가 없거나 명령이 실패하면 서버 인스턴스는 자기 메모리로만 동작합니다(fail-open). 이때 다른 서버 인스턴스가 낸 이벤트는 받지 못하고 연결 상한도 인스턴스마다 셉니다. 실패는 로그에 `EIA SSE Redis … 실패` 로 한 번 남고 복구되면 `… 복구` 가 남습니다.
- 닫기 신호(`eia:sse:close`) 발행이 실패하면 실패할 때마다 error 로그 `EIA SSE Redis 닫기 신호 발행 실패` 가 남습니다. 다른 서버 인스턴스에 붙은 트리거 단위 토큰(`itk_*`) 스트림은 신호를 받지 못해도 60초마다 하는 토큰 재확인 때 닫힙니다.

---

## 운영 중에 지켜볼 것

배포한 뒤 지켜볼 신호와 대응은 [운영 런북](RUNBOOK.md)에 있다.

## Smoke 테스트

```bash
# 매니페스트 syntax / 렌더 확인
kubectl kustomize k8s/overlays/local | kubectl apply --dry-run=client -f -
kubectl kustomize k8s/overlays/staging > /tmp/staging.yaml && kubectl apply --dry-run=client -f /tmp/staging.yaml

# 기동 후 헬스 체크
kubectl -n clemvion get pods
kubectl -n clemvion exec deploy/backend -- wget -qO- http://localhost:3011/api/health
kubectl -n clemvion exec deploy/frontend -- wget -qO- http://localhost:3000/api/health
```
