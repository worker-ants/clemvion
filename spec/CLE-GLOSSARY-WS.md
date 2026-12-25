---
id: "CLE-GLOSSARY-WS"
title: "용어 사전 — 제품과 워크스페이스"
type: "convention"
version: 13
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-GLOSSARY"
ancestors: ["CLE-VISION", "CLE-GLOSSARY"]
area: null
content_hash: "35645740b13fe4d3498af1bba5c3f5508f29ce6819f1ecb03ccd378d1cad7730"
read_as: "approved_fallback"
task: "CLE-T-73JK04"
source_paths: []
mirror_sha256: "4b9ef1139300ddda25b03e207dd2b309f5141870ffa83980c17d80fcf1042fcf"
etag: "sha256-80f9c8f09410d75b3f2fb482d014b4f81a23ba51eb83bc98088edf7a6ab8c9d0"
---
## 개요

[용어 사전](CLE-GLOSSARY.md) 의 「제품과 워크스페이스」 영역 용어다. 표기 원칙 · 약어와 표의 열 순서는 [용어 사전](CLE-GLOSSARY.md) 에, 상태값 표기는 [용어 사전 — 상태값과 enum 표기](CLE-GLOSSARY-STATUS.md) 에 있다. 여러 영역에 걸친 같은 말은 [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 이 가른다.

## 용어

| 표준 용어 | 영문 · 코드 식별자 | 정의 | 쓰지 않는 표기 | 기준 문서 |
| --- | --- | --- | --- | --- |
| Clemvion | Clemvion | 이 제품의 이름. 영문 한 가지로만 쓴다. | 없음 | [브랜드](CLE-UI/CLE-UI-BRAND.md) |
| SaaS | SaaS | 클라우드에서 여러 고객이 함께 쓰는 배포 형태. | 없음 | [Clemvion 제품 개요](CLE-VISION.md) |
| 셀프 호스팅 | self-hosting | 고객이 자기 인프라에 직접 설치해 운영하는 배포 형태. 코드는 SaaS 와 같다. | 셀프호스트, 온프레미스(같은 뜻으로) | [Clemvion 제품 개요](CLE-VISION.md) |
| 사용자 | User, `user` | 로그인 계정 한 명. | 유저 | [계정과 워크스페이스 데이터 흐름](CLE-ACCT/CLE-ACCT-DATA.md) |
| 워크스페이스 | Workspace, `workspace` | 워크플로우·통합·설정 같은 리소스를 격리하는 단위. 사용자는 개인 워크스페이스 1개와 팀 워크스페이스 여러 개에 속한다. | 작업 공간, Workspace(본문) | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 개인 워크스페이스 | personal workspace, `Workspace.type=personal` | 가입할 때 자동으로 생기는 1인 워크스페이스. 삭제·나가기·초대·소유자 이양을 할 수 없다. | personal workspace(본문) | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 팀 워크스페이스 | team workspace, `Workspace.type=team` | 사용자가 만들고 멤버를 초대하는 공유 워크스페이스. | team workspace(본문) | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 현재 워크스페이스 | active workspace, `activeWorkspaceId`, `X-Workspace-Id` | 화면이나 요청이 대상으로 삼는 워크스페이스. 화면은 주소의 슬러그로 정한다. 서버가 정하는 방법과 우선순위는 기준 문서에 있다. 쓸 때 어느 층의 값인지 밝힌다. | 활성 워크스페이스, 워크스페이스 컨텍스트, 세션 workspaceId | [HTTP API 규약](CLE-API/CLE-API-CONV.md), [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 워크스페이스 슬러그 | slug, `Workspace.slug` | URL `/w/<slug>/…` 에 들어가는 워크스페이스 식별자. 만들 때 정하고 바꾸지 않는다. 화면 라우팅 기준이며 서버 인가 기준은 아니다. | URL slug | [레이아웃과 내비게이션](CLE-UI/CLE-UI-LAYOUT.md) |
| 워크스페이스 설정 | workspace settings, `Workspace.settings` | 워크스페이스마다 두는 설정 키 묶음(기본 시간대, 임베드 허용 도메인, 동시 실행 제한). 관리 화면을 가리킬 때는 "워크스페이스 관리 화면" 이라고 쓴다. | 없음 | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 기본 시간대 | default timezone, `Workspace.settings.timezone` | 워크스페이스마다 정하는 IANA 시간대. 이 값을 쓰는 기능은 기준 문서에 있다. | 기본 타임존 | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md#기본-시간대) |
| 멤버 | Member, `WorkspaceMember` | 워크스페이스에 속한 사용자. 역할과 상관없이 소속된 사람 전체를 말한다. | 구성원, 멤버(편집자 역할 이름으로) | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 멤버 ID | member id, `workspace_member.id` | 멤버 관련 API 와 소유자 이양이 받는 식별자. 사용자 ID(`user.id`)와 다르다. | 없음 | [계정과 워크스페이스 데이터 흐름](CLE-ACCT/CLE-ACCT-DATA.md) |
| 역할 | Role, `WorkspaceMember.role` | 워크스페이스 안 권한 등급. 소유자·관리자·편집자·뷰어 네 단계이고 위 역할은 아래 역할 권한을 모두 포함한다. | 권한 레벨 | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 소유자 | Owner, `owner` | 워크스페이스를 삭제하거나 소유권을 넘길 수 있는 최상위 역할. | Owner(본문) | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 관리자 | Admin, `admin` | 멤버와 워크스페이스 설정을 관리하는 역할. 관리자 역할을 주고받는 규칙은 [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md#관리자-역할-규칙) 에 있다. 제품을 운영하는 사람은 "운영자" 로 쓴다. | Admin(본문), 어드민, 관리자(운영자 뜻으로) | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 편집자 | Editor, `editor` | 워크플로우·트리거·스케줄을 만들고 실행하는 역할. 현재 화면 라벨은 "멤버" 다(결정 항목 D10). | Editor(본문), 멤버(역할 이름으로) | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 뷰어 | Viewer, `viewer` | 읽기만 할 수 있는 역할. | 조회자, Viewer(본문) | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 권한 하한 | minimum role, `@Roles()`, `RoleGate` | 화면이나 API 가 요구하는 최소 역할. 본문은 "관리자 이상" 처럼 쓴다. | Admin+, admin 이상, Editor+, editor+, editor 이상(본문) | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 권한 매트릭스 | RBAC matrix, `RolesGuard` | 리소스와 역할마다 허용 동작을 적은 표. 한 문서에만 둔다. | 역할 권한 매트릭스, RBAC 요약 | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 참조의 소속 | reference ownership, `assertReferenceInScope` | 요청 본문으로 받아 컬럼에 저장하는 참조 id 가 가리켜도 되는 범위. 범위와 검사하는 시점 · 층은 기준 문서에 있다. 요청 대상 워크스페이스를 보는 가드 검사와 다르다. | cross-workspace refs(본문) | [데이터 모델 개요](CLE-PLAT/CLE-PLAT-DATA.md) |
| 운영자 | operator | 제품을 배포하고 운영하는 사람. 워크스페이스 관리자 역할과 다르다. | 관리자 개입(이 뜻으로), 시스템 관리자 | [시스템 아키텍처](CLE-PLAT/CLE-PLAT-ARCH.md) |
| 초대 | Invitation, `WorkspaceInvitation` | 관리자 이상이 이메일로 보내는 팀 워크스페이스 합류 요청. 관리자 역할을 주고받는 규칙은 [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md#관리자-역할-규칙) 에 있다. 기한 안에 한 번만 쓸 수 있고 받는 사람 이메일이 일치해야 한다. | invitation(본문) | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 초대 토큰 | invitation token, `invitationToken`, `token` | 초대 링크에 들어가는 일회용 토큰. | 없음 | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 멤버 직접 추가 | add member, `POST /api/workspaces/:id/members` | 이미 가입한 사용자를 메일 없이 바로 멤버로 넣는 경로. 초대와 다른 합류 경로다. | 가입 사용자 즉시 추가 | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 소유자 이양 | transfer ownership, `transfer-ownership` | 현재 소유자가 다른 멤버에게 소유자 역할을 넘기는 동작. 기존 소유자는 관리자가 된다. | 소유권 이전, Owner 이양, 양도 | [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) |
| 가입 | sign up | 이메일과 비밀번호, 또는 소셜 로그인으로 계정을 만드는 절차. 초대 링크로 가입하면 초대도 함께 수락한다. | 없음 | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| 소셜 로그인 | OAuth login, `auth_oauth_state` | Google·GitHub 같은 외부 계정으로 로그인하는 방식. 통합의 OAuth 연결과 다른 흐름이다. | 없음 | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| OAuth 전용 계정 | OAuth-only account, `password_hash IS NULL` | 비밀번호 없이 소셜 로그인으로만 가입한 계정. 이 계정이 계정 재인증을 할 수 있는 조건은 [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md#세션-정책) 에 있다. | OAuth-only, OAuth 단독 가입 | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| 2단계 인증 | 2FA | 비밀번호 다음에 한 번 더 확인하는 로그인 단계. TOTP 와 Passkey·보안 키 두 방식이 있다. | 이중 인증, 2FA(본문 단독) | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| TOTP | TOTP, `two_factor_enabled` | 인증 앱이 만드는 6자리 코드로 하는 2단계 인증. `two_factor_enabled` 는 TOTP 사용 여부만 뜻한다. | OTP | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| Passkey·보안 키 | WebAuthn, `WebAuthnCredential` | 브라우저 WebAuthn 인증기로 하는 2단계 인증. 로그인에서 어느 방식을 쓰는지는 [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md#2단계-인증-방식-선택) 이 정한다. | 패스키, WebAuthn(본문 단독) | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| 복구 코드 | recovery code, `totp_recovery_codes`, `webauthn_recovery_codes` | 2단계 인증 수단을 잃었을 때 쓰는 일회용 코드. TOTP 와 Passkey 가 코드 묶음을 따로 쓴다. | 백업 코드 | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| 챌린지 토큰 | `challengeToken` | 로그인 1단계를 통과한 뒤 2단계 인증 검증을 부를 때 쓰는 단기 토큰. | 없음 | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| Passkey 인증 챌린지 | `optionsToken` 의 `challenge` | 로그인 2단계 Passkey 옵션 토큰(`optionsToken`, `kind=webauthn_auth`)에 담는 무작위 값. 인증기가 이 값에 서명한다. 챌린지 토큰과 다르다. | Passkey 챌린지(단독) | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| 계정 잠금 | account lock, `ACCOUNT_LOCKED` | 로그인이 연속으로 정한 횟수만큼 실패하면 한동안 로그인을 막는 상태. | 없음 | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| 이메일 변경 | email change, `pendingEmail` | 계정 재인증, 새 주소 확인 메일, 링크 확인 순서로 로그인 이메일을 바꾸는 절차. 확정되면 모든 로그인 세션을 끊고 현재 기기에는 로그인 세션을 새로 발급한다. | 없음 | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| 비밀번호 재설정 | password reset | 로그인하지 못할 때 메일 링크로 비밀번호를 새로 정하는 절차. 로그인한 상태에서 바꾸는 것은 "비밀번호 변경" 이다. | 없음 | [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) |
| 로그인 세션 | login session, refresh token family, `family_id` | 기기 하나의 로그인 상태. 리프레시 토큰이 바뀌어도 `family_id` 가 같으면 같은 세션이다. 목록·강제 종료·재사용 감지가 이 단위로 동작한다. | 디바이스 세션, family(본문), 세션(단독) | [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) |
| 액세스 토큰 | access token, `accessToken` | API 호출에 쓰는 수명이 짧은 JWT. | Access Token(본문) | [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) |
| 리프레시 토큰 | refresh token, `refreshToken` | 액세스 토큰을 다시 받을 때 쓰는 토큰. HttpOnly 쿠키로 오간다. | refresh 토큰, Refresh Token(본문) | [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) |
| 토큰 회전 | refresh token rotation | 리프레시 토큰을 쓸 때마다 새 토큰을 주고 옛 토큰을 바로 무효로 만드는 동작. 옛 토큰이 다시 쓰이면 세션 전체를 끊는다. | 회전(단독) | [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) |
| 로그인 유지 | remember me, `rememberMe` | 켜면 리프레시 토큰 수명이 길어지는 로그인 옵션. | Remember me, remember-me | [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) |
| 세션 강제 종료 | session revoke | 사용자가 특정 로그인 세션이나 다른 모든 세션을 끝내는 동작. | 세션 revoke | [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) |
| 계정 재인증 | reauthentication, `verifyReauth` | 세션 강제 종료나 이메일 변경 전에 비밀번호 또는 TOTP 로 본인임을 다시 확인하는 절차. 자격 증명이 모자라면 `REAUTH_REQUIRED` 를 낸다. 다른 실패 코드는 기준 문서에 있다. | 재인증(단독), step-up | [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) |
| 비밀번호 재확인 | password re-check, `verifyPasswordForUser` | 비밀번호만 받아 확인하는 본인 확인 단계(`verifyPasswordForUser`). 쓰는 동작과 에러 코드는 기준 문서에 있다. | 재인증(이 뜻으로) | [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) |
| 로그인 힌트 쿠키 | `has_session` | 프론트 서버가 로그인 여부를 미리 짐작하는 쿠키. 인증 수단이 아니다. | 없음 | [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) |
| 복귀 경로 | post-login return path, `redirect` | 로그인한 뒤 돌아갈 같은 출처 경로. 로그인 화면 주소의 `redirect` 쿼리로 넘긴다. | 리다이렉트 경로, 돌아갈 경로 | [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) |
| 내 프로필 | profile | 이름·비밀번호·언어·테마·보안 설정을 바꾸는 화면. | 없음 | [내 프로필](CLE-ACCT/CLE-ACCT-PROFILE.md) |
| 사용자 가이드 | User Guide, `/docs` | 앱 안에서 보는 한국어·영어 사용 설명서. | 유저 가이드, 사용자 매뉴얼, 매뉴얼, User Guide(본문) | [사용자 가이드](CLE-UI/CLE-UI-GUIDE.md) |
| 빈 상태 | empty state, `EmptyState` | 데이터가 없거나 필터 결과가 0건일 때 보이는 안내와 버튼. | Empty State(본문) | [오류 화면과 빈 상태](CLE-UI/CLE-UI-ERRORS.md) |
| 전체 화면 오류 | error page variant | 세션 만료·권한 없음·페이지 없음·서버 에러·네트워크 에러 때 보이는 전체 화면 안내. | 없음 | [오류 화면과 빈 상태](CLE-UI/CLE-UI-ERRORS.md) |
| 인라인 안내 | inline alert | 화면 안에 계속 보이는 안내 상자. 인앱 알림과 다르다. | Inline Alert, 인라인 알림 | [레이아웃과 내비게이션](CLE-UI/CLE-UI-LAYOUT.md) |
| 상세 드로어 | detail drawer, `SlideDrawer` | 목록 행을 누르면 오른쪽에서 열리는 상세 패널. | 상세 패널, 우측 슬라이드 패널, drawer(본문) | [레이아웃과 내비게이션](CLE-UI/CLE-UI-LAYOUT.md) |
| 딥링크 | deep link | 특정 리소스 화면을 곧바로 여는 링크. 알림에서 리소스로, 스케줄에서 트리거로 이동할 때 쓴다. | drill-down | [레이아웃과 내비게이션](CLE-UI/CLE-UI-LAYOUT.md) |
| 옛 경로 흡수 라우트 | catch-all route | 슬러그 없는 옛 경로를 현재 워크스페이스 슬러그 경로로 넘기는 라우트. | catch-all(본문) | [레이아웃과 내비게이션](CLE-UI/CLE-UI-LAYOUT.md) |
| 마켓플레이스 | Marketplace | 워크플로우 템플릿·AI 에이전트 프리셋·통합 플러그인·커스텀 노드를 게시하고 설치하는 공간. 아직 구현하지 않았다. | Marketplace(본문) | [마켓플레이스 (구상)](CLE-UI/CLE-UI-MARKET.md) |
| 커스텀 노드 | custom node | 마켓플레이스로 설치할 사용자 정의 노드. 구현 전이다. | 노드 플러그인, 커스텀 플러그인 노드 | [마켓플레이스 (구상)](CLE-UI/CLE-UI-MARKET.md) |

## Rationale

2026-10-02 에 [용어 사전](CLE-GLOSSARY.md) 한 문서의 「제품과 작업 공간」 절에서 옮겼다. 나눈 이유와 표준을 고른 기준은 그 문서의 Rationale 에 있다.

### 미러 반영 리뷰 뒤 고친 행

결정일: 2026-10-04

- 「현재 워크스페이스」 · 「참조의 소속」: 두 정의 칸에는 2026-10-02 분할 때부터 기준 문서의 규칙(서버가 워크스페이스를 정하는 우선순위, 참조 범위와 거부 시점)이 있었다. 2026-10-03 정의 보정은 문장을 나누고 장기 기준(토큰 클레임이 정본)을 더했다. 색인 개요의 「이 사전은 이름과 한 줄 정의만 정한다」 에 맞춰 둘 다 정의 칸에서 뺐다. 화면이 주소의 슬러그로 정한다는 구분은 남겼다. 서버 쪽 규칙은 [HTTP API 규약](CLE-API/CLE-API-CONV.md) 과 [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) 에, 참조 범위와 거부 시점은 [데이터 모델 개요](CLE-PLAT/CLE-PLAT-DATA.md) 의 「참조의 소속」 절에 있다.

### 정의 보정

결정일: 2026-10-03

NERV Task `CLE-T-V22XN8` 가 정한 정의 보정을 반영했다.

- 「편집자」 의 결정 항목에 번호를 붙였다. D10(editor 역할의 화면 라벨)이다.
- 「현재 워크스페이스」 · 「참조의 소속」: 비문과 한 칸에 몰린 정보를 문장으로 나눴다. 「현재 워크스페이스」 의 옛 정의는 지금의 우선순위(헤더 먼저)만 적었다. 이번에 [HTTP API 규약](CLE-API/CLE-API-CONV.md) 의 장기 기준(토큰 클레임이 정본)을 함께 적었다. 지금 인가가 헤더를 먼저 보는 것은 그대로다. 2026-10-04 에 이 우선순위 설명은 정의 칸에서 뺐다(위 소절).
- 「초대」 · 「초대 토큰」 · 「복구 코드」 · 「계정 잠금」 · 「액세스 토큰」 · 「로그인 유지」 · 「로그인 힌트 쿠키」: 정의에서 기준 문서의 수치를 뺐다(색인 표기 원칙 14).

### 「참조의 소속」 에서 검사 층을 뺐다

결정일: 2026-10-05

2026-10-05 에 [데이터 모델 개요](CLE-PLAT/CLE-PLAT-DATA.md#워크스페이스-범위-참조를-복합-fk-로도-막는다) 가 범위 참조를 복합 외래 키로도 막았다(NERV Task `CLE-T-QTRRE6`). 「참조의 소속」 정의가 «서버가 저장할 때 본다» 만 적어서 DB 층이 빠져 보였다. 그 결정의 스펙 초안 검토가 짚었고(finding 01a10aa3-fc14-73ad-a139-29324f1fed98) NERV Task `CLE-T-K9S0TE` 로 넘겼다. DB 층을 정의에 더하는 대신 «서버가 저장할 때 본다» 도 빼고 «범위와 검사하는 시점 · 층은 기준 문서에 있다» 로 일반화했다. 2026-10-04 에 범위와 거부 시점을 정의 칸에서 뺀 것과 같은 방향이다. 대상 참조의 수는 기준 문서가 바뀔 때 사전을 낡게 만든다(색인 표기 원칙 14). 「복합 외래 키」 는 등재하지 않았다. 약어 `FK` 는 색인 약어 표에 있고 [데이터 모델 개요](CLE-PLAT/CLE-PLAT-DATA.md) 가 첫 사용에 풀어 쓴다.

### 「비밀번호 재확인」 을 한 줄 정의로 줄였다

결정일: 2026-10-10

2026-10-10 에 2단계 인증(TOTP) 끄기가 비밀번호와 인증 코드를 함께 받게 됐다(NERV Task `CLE-T-75TDTN`). 「비밀번호 재확인」 정의는 2단계 인증 끄기를 비밀번호만 받는 본인 확인의 예로 들고 있어서 이 변경과 맞지 않았다. 처음 초안은 예를 「Passkey 복구 코드 재발급」 으로 좁히고 2단계 인증 끄기가 비밀번호와 인증 코드를 함께 받는다는 문장을 더했다. 같은 날 초안 일관성 검토가 이 문장들이 기준 문서의 규칙이라고 짚었다. 2026-10-04 · 10-05 선례(정의 칸에서 규칙을 뺀다)에 따라 정의를 «비밀번호만 받아 확인하는 본인 확인 단계» 로 줄였다. 이 단계를 쓰는 동작과 에러 코드는 [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) 과 [에러 코드 규약과 카탈로그](CLE-API/CLE-API-ERRCODES.md) 에 있다. 2단계 인증 끄기가 이 단계를 거친 뒤 인증 코드를 따로 확인한다는 것은 [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) 이 정한다.

기각한 대안은 둘이다.

- 2단계 인증 끄기를 「계정 재인증」 의 예로 옮긴다: 계정 재인증(`verifyReauth`)은 비밀번호와 TOTP 중 하나만 받는다. 2단계 인증 끄기는 둘을 모두 받는다. 옮기면 두 용어의 구분이 흐려진다.
- 쓰는 동작의 예와 2단계 인증 끄기 문장을 정의에 남긴다(처음 초안): 색인 개요의 「이 사전은 이름과 한 줄 정의만 정한다」 에 어긋난다. 이번처럼 기준 문서의 동작이 바뀌면 정의가 틀린 말이 된다.

### 「관리자」 · 「초대」 에 관리자 역할 규칙의 위치를 적었다

결정일: 2026-10-10

2026-10-10 에 관리자 역할 값을 바꾸는 동작을 소유자 전용으로 정했다(NERV Task `CLE-T-0W7CA7`, [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md#관리자-역할-규칙)). 「초대」 정의는 «관리자 이상이 이메일로 보내는» 만 적어서 관리자가 어떤 역할로든 초대할 수 있다고 읽혔다. 처음 초안은 「관리자」 와 「초대」 에 규칙 문장을 더했다. 같은 날 초안 일관성 검토가 이 문장들이 2026-10-04 · 10-05 선례(정의 칸에서 규칙을 뺀다)와 어긋난다고 짚었다. 그래서 두 행 모두 «관리자 역할을 주고받는 규칙은 [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md#관리자-역할-규칙) 에 있다» 로 일반화했다. 「초대」 는 이 문장으로 하한(관리자 이상)만 보고 모든 역할을 초대할 수 있다고 읽지 않게 한다.

기각한 대안은 둘이다.

- 규칙 문장을 정의에 둔다(처음 초안): 색인 개요의 「이 사전은 이름과 한 줄 정의만 정한다」 에 어긋난다. 동작마다의 결과는 [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md#관리자-역할-규칙) 에 있고 그쪽이 바뀌면 사전도 함께 고쳐야 한다.
- 「소유자」 정의에도 같은 안내를 적는다: 같은 안내가 여러 행에 있으면 한쪽만 고쳐질 수 있다. 제약을 받는 「관리자」 와 오해가 생긴 「초대」 에만 적었다.

### 「OAuth 전용 계정」 에서 계정 재인증 규칙 문장을 뺐다

결정일: 2026-10-17

NERV Task `CLE-T-D331TT` 에서 [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) 의 `REAUTH_NOT_AVAILABLE` 조건을 "비밀번호도 TOTP 도 없는 계정" 으로 바로잡았다. 계정 재인증(`verifyReauth`)은 비밀번호와 TOTP 만 받기 때문이다. 「OAuth 전용 계정」 정의는 "2단계 인증도 없으면 계정 재인증을 할 수 없다" 고 적었다. 이 사전에서 2단계 인증은 TOTP 와 Passkey 를 함께 뜻한다. 그래서 Passkey 만 등록한 OAuth 전용 계정은 계정 재인증을 할 수 있는 것으로 읽혔다. 정의 칸의 규칙 문장이 기준 문서와 어긋난 사례다. 2026-10-04 의 「현재 워크스페이스」 · 「참조의 소속」 과 2026-10-10 의 「비밀번호 재확인」 · 「관리자」 · 「초대」 처럼 규칙 문장을 빼고 기준 문서를 가리키는 문장으로 바꿨다.

같은 Task 에서 「Passkey·보안 키」 정의의 로그인 선택 규칙 문장("하나라도 등록돼 있으면 로그인 때 이 방식만 보여 주고 TOTP 로 자동 전환하지 않는다")도 뺐다. 같은 날 사람 결정으로 Passkey 기능이 꺼지면 TOTP 가 켜진 사용자는 TOTP 로 로그인하게 됐다. 그 예외를 한 줄 정의에 담을 수 없어 기준 문서를 가리키게 했다.

기각한 대안은 하나다.

- 조건을 "TOTP 도 없으면" 으로 고쳐 정의에 남긴다(처음 초안): 색인 개요의 「이 사전은 이름과 한 줄 정의만 정한다」 에 어긋난다. 계정 재인증 수단이 바뀌면 정의가 다시 틀린 말이 된다.

### 「Passkey 인증 챌린지」 를 더하고 「챌린지 토큰」 정의를 고쳤다

결정일: 2026-10-17

NERV Task `CLE-T-D331TT` 에서 [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) 이 로그인 Passkey 인증 챌린지를 한 번만 쓰기로 정했다. 챌린지라는 이름이 붙은 값이 챌린지 토큰, 로그인 1단계 응답의 `methods` 챌린지, Passkey 인증 챌린지 셋이 됐다. 줄여 쓴 「Passkey 챌린지」 로는 어느 값인지 알 수 없다. 그래서 「Passkey 인증 챌린지」 를 올리고 단독 「Passkey 챌린지」 를 쓰지 않는 말로 적었다.

「챌린지 토큰」 정의의 "비밀번호를 통과한 뒤" 는 "로그인 1단계를 통과한 뒤" 로 고쳤다. 로그인 1단계에는 비밀번호 말고도 계정 잠금과 이메일 인증 확인이 든다.

### 「복귀 경로」 를 더했다

결정일: 2026-11-13

NERV Task `CLE-T-2NQ857` 에서 세션 만료 오류 화면도 경로와 쿼리를 `redirect` 에 담게 했다([오류 화면과 빈 상태](CLE-UI/CLE-UI-ERRORS.md)). 로그인한 뒤 돌아갈 경로를 [세션과 토큰](CLE-ACCT/CLE-ACCT-SESSION.md) · [워크스페이스와 멤버](CLE-ACCT/CLE-ACCT-WS.md) 는 «복귀 경로» 로, [가입과 로그인](CLE-ACCT/CLE-ACCT-SIGNIN.md) 은 «돌아갈 경로» 로 불렀다. 쓰는 문서가 넷으로 늘어 이름을 하나로 정했다.

«리다이렉트 경로» 는 쓰지 않는 표기로 두었다. [HTTP Request 노드](CLE-NODE-INT/CLE-NODE-HTTP.md) 가 HTTP 3xx 응답이 가리키는 곳을 «리다이렉트 대상» 이라 부른다. 로그인 뒤 이동은 HTTP 리다이렉트가 아닐 때도 있다(로그인 폼이 하는 화면 이동).

### 「기본 시간대」 정의에서 쓰는 기능의 목록을 뺐다

결정일: 2026-12-25

NERV Task `CLE-T-73JK04` 에서 [통계](CLE-OBS/CLE-OBS-STATS.md#기간-해석)도 하루를 이 시간대로 나누게 했다. 옛 정의는 스케줄과 AI 노드 시스템 컨텍스트만 적어 실제보다 좁아졌다. 쓰는 기능을 늘려 적는 대신 목록을 빼고 기준 문서를 가리킨다. 기능이 늘 때마다 정의가 낡는 것을 막고 2026-10-04 · 10-10 선례(정의 칸에서 규칙을 뺀다)와도 같다.
