---
id: "CLE-GLOSSARY-OBS"
title: "용어 사전 — 관측과 운영"
type: "convention"
version: 10
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-GLOSSARY"
ancestors: ["CLE-VISION", "CLE-GLOSSARY"]
area: null
content_hash: "b2317cfe8cdd7dd4cf0cd55b6d30ecfb34b7c3bf42d095b828d7da8ec97fa253"
read_as: "approved_fallback"
task: "CLE-T-J1YA0X"
source_paths: []
mirror_sha256: "a923e4231eeb63cdc490e04412e43b75d9d3330f3e41485fd10bcb9aad1a9353"
etag: "sha256-4a4419a33e4964ab58693c9f3987fbb481c7bc52eeea9b6405d9c08e621b2e86"
---
## 개요

[용어 사전](CLE-GLOSSARY.md) 의 「관측과 운영」 영역 용어다. 표기 원칙 · 약어와 표의 열 순서는 [용어 사전](CLE-GLOSSARY.md) 에, 상태값 표기는 [용어 사전 — 상태값과 enum 표기](CLE-GLOSSARY-STATUS.md) 에 있다. 여러 영역에 걸친 같은 말은 [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 이 가른다.

## 용어

| 표준 용어 | 영문 · 코드 식별자 | 정의 | 쓰지 않는 표기 | 기준 문서 |
| --- | --- | --- | --- | --- |
| 대시보드 | Dashboard | 로그인 뒤 첫 화면. 요약 카드와 최근 워크플로우·실행을 보여 준다. | 홈 | [대시보드](CLE-OBS/CLE-OBS-DASHBOARD.md) |
| 통계 | Statistics | 실행·노드·토큰 통계 화면과 API. | 없음 | [통계](CLE-OBS/CLE-OBS-STATS.md) |
| 성공률 | success rate, `successRate` | 기간 안 전체 실행 중 완료 비율. 분모에 실행 중·대기 중·취소됨도 들어간다. | Success Rate(본문) | [통계](CLE-OBS/CLE-OBS-STATS.md) |
| 실패율 | failure rate, `failure_rate` | 기간 안 전체 실행 중 실패(`failed`) 비율. 취소됨은 실패로 세지 않고 분모에만 들어간다. 통계 화면과 알림 규칙이 함께 쓴다. SOP 도구 호출 실패율과 다르다. | Failure Rate(본문) | [통계](CLE-OBS/CLE-OBS-STATS.md) |
| 평균 전체 경과 | average total elapsed | 완료(`completed`) 실행의 `duration_ms`(전체 경과) 평균. 입력 대기 시간이 들어간다. | 평균 실행 시간, Avg Time, Avg Duration | [통계](CLE-OBS/CLE-OBS-STATS.md) |
| 오류 분포 | Error Distribution | 실패 실행을 워크플로우별로 나눈 차트. 에러 코드별 분류가 아니다. | 에러 발생 빈도 및 유형별 분류 | [통계](CLE-OBS/CLE-OBS-STATS.md) |
| 노드 통계 | node statistics | 노드 유형별 실행 수·평균 전체 경과(노드 실행의 `node_execution.duration_ms` 평균. `completed` 한정이 아니다)·오류율과 병목 표시. | 없음 | [통계](CLE-OBS/CLE-OBS-STATS.md) |
| 시스템 상태 | System Status | 워크스페이스와 상관없이 BullMQ 큐 상태를 보여 주는 화면과 API. 헬스 체크와 다르다. | SysStatus | [시스템 상태](CLE-OBS/CLE-OBS-STATUS.md) |
| 큐 그룹 | queue group | 시스템 상태 화면이 큐를 묶는 네 그룹(실행, 지식 저장소, 알림·통합, 스케줄·시스템). "알림·통합" 의 알림은 EIA 알림 웹훅이다. | 없음 | [시스템 상태](CLE-OBS/CLE-OBS-STATUS.md) |
| 큐 건강도 | queue health | 큐 상태 판정. 값과 화면 라벨은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | 없음 | [시스템 상태](CLE-OBS/CLE-OBS-STATUS.md) |
| 최근 실패·누적 보관 | `recentFailed`, `failed` | 최근 윈도우 안의 실패 수와 큐가 아직 보관 중인 실패 수. 누적 보관은 전체 기간 합계가 아니다. | 누적(단독) | [시스템 상태](CLE-OBS/CLE-OBS-STATUS.md) |
| 헬스 체크 | health check, `/api/health`, `/api/health/live` | DB·Redis 를 점검하는 준비 상태 API 와 늘 200 을 돌려주는 생존 확인 API. | Health check(본문) | [로깅과 헬스 체크](CLE-OBS/CLE-OBS-LOGGING.md) |
| 감사 로그 | Audit Log, `AuditLog` | 워크스페이스 안 변경 동작을 한 행씩 남기는 기록. 관리자 이상만 본다. | Audit Log(본문), 감사(단독) | [감사 로그](CLE-OBS/CLE-OBS-AUDIT.md) |
| 감사 액션 | audit action, `AuditLog.action` | `<resource>.<verb>` 형식의 동작 식별자(예: `integration.created`). | action(본문), audit action(본문) | [감사 action 명명](CLE-OBS/CLE-OBS-AUDITNAME.md) |
| 로그인 이력 | Login History, `LoginHistory` | 로그인 성공·실패·로그아웃 같은 인증 이벤트를 사용자별로 남기는 기록. 보존 기간이 있다. 본인만 본다. 감사 로그와 다른 기록이다. | Login History(본문) | [감사 로그](CLE-OBS/CLE-OBS-AUDIT.md) |
| 인앱 알림 | Notification, `notification` | 사용자에게 벨과 이메일로 보내는 알림. 본문에서 "알림" 은 이 뜻으로만 쓴다. | Notifications(본문), 벨 알림 | [알림](CLE-OBS/CLE-OBS-NOTIFY.md) |
| 알림 유형 | `Notification.type` | 인앱 알림의 종류(`execution_failed`, `integration_expired`, `alert_failure_rate` 등). 전체 값은 기준 문서에 있다. | 없음 | [알림](CLE-OBS/CLE-OBS-NOTIFY.md) |
| 알림 채널 | `Notification.channel` | 알림이 전달되는 경로. 값과 본문 표기는 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. 채팅 채널·WebSocket 구독 채널과 다르다. | 채널(단독) | [알림](CLE-OBS/CLE-OBS-NOTIFY.md) |
| 알림 닫기 | dismiss, `dismissed_at` | 알림을 목록과 개수에서 숨기는 동작. 행을 지우지 않는다. 화면 버튼은 "닫기", "모두 지우기" 다. | 알림 삭제(이 동작을) | [알림](CLE-OBS/CLE-OBS-NOTIFY.md) |
| 알림 필터 | notification filter | 알림 팝오버의 분류 칩(전체, 일반, 통합 액션 필요). | 없음 | [알림](CLE-OBS/CLE-OBS-NOTIFY.md) |
| 알림 규칙 | Alert Rule, `AlertRule` | 실행 실패율·평균 전체 경과·LLM 비용이나 SOP 위반 건수·도구 호출 실패율이 임계치를 넘으면 인앱 알림을 보내는 워크스페이스 규칙. | 알람, 알림 룰, Alert Rule(본문) | [알림](CLE-OBS/CLE-OBS-NOTIFY.md) |
| 평가 기간 | `window_iso` | 알림 규칙이 지표를 모으는 기간(ISO 8601 기간). 화면 라벨은 "기간", "윈도우" 다. | 없음 | [알림](CLE-OBS/CLE-OBS-NOTIFY.md) |
| 알림 설정 | notification preferences, `notification_preferences` | 알림 유형별 인앱(벨) · 이메일 수신 여부와 일일 요약 메일 수신 여부. 인앱은 기본 켜짐, 실행·스케줄 실패 메일은 기본 켜짐, 통합 만료 메일과 일일 요약 메일은 기본 꺼짐이다. 알림 규칙과 다르다. | 없음 | [알림 설정과 이메일](CLE-OBS/CLE-OBS-NOTIFY-SETTINGS.md) |
| 부수 기록 실패 흡수 | best-effort | 감사 로그·로그인 이력·사용량 기록이 실패해도 주 동작을 막지 않는 방식. | swallow, 삼킨다 | [로깅과 헬스 체크](CLE-OBS/CLE-OBS-LOGGING.md) |
| 보존 배치 | pruner | 로그인 이력과 활동 로그의 오래된 행을 지우는 반복 작업. 감사 로그에는 없다. | 없음 | [감사 로그](CLE-OBS/CLE-OBS-AUDIT.md) |
| 비즈니스 메트릭 | business metrics, `clemvion.*` | OTel 로 내보내는 운영 지표. | 없음 | [로깅과 헬스 체크](CLE-OBS/CLE-OBS-LOGGING.md) |
| 로그 마스킹 | log masking | 서버 로그에 자격 증명과 이메일 주소가 남지 않게 가리는 규칙. | 없음 | [로깅과 헬스 체크](CLE-OBS/CLE-OBS-LOGGING.md) |

## Rationale

2026-10-02 에 [용어 사전](CLE-GLOSSARY.md) 한 문서의 「관측과 운영」 절에서 옮겼다. 나눈 이유와 표준을 고른 기준은 그 문서의 Rationale 에 있다.

### 정의 보정

결정일: 2026-10-03

NERV Task `CLE-T-V22XN8` 가 정한 정의 보정을 반영했다.

- 「큐 건강도」 · 「알림 채널」: 값 목록을 지우고 색인 「상태값과 enum 표기」 를 가리킨다. 「알림 유형」 은 값 개수(열 가지)를 지우고 대표 값만 남겼다. 값이 늘 때마다 정의가 낡는다.
- 「최근 실패·누적 보관」 · 「로그인 이력」 · 「평가 기간」 · 「보존 배치」: 정의에서 기준 문서의 수치를 뺐다(색인 표기 원칙 14).

### 「평균 실행 시간」을 「평균 전체 경과」로 바꿨다

결정일: 2026-11-14

대시보드와 통계의 평균은 완료(`completed`) 실행의 `duration_ms` 평균이다. 실행 화면에서 「실행 시간」은 입력 대기를 뺀 순수 실행 시간이고 `duration_ms` 는 「전체 경과」다. 그래서 이 평균을 「평균 실행 시간」으로 부르면 두 화면의 기준이 갈린다. 이름은 [통계](CLE-OBS/CLE-OBS-STATS.md) 의 Rationale 「평균은 「전체 경과」로 부른다 (2026-11-14)」 를 따른다. 옛 이름은 「쓰지 않는 표기」 열로 옮겼다.

- 알림 규칙의 `duration` 유형도 같은 값이다. 평가 코드가 `completed` 실행의 `duration_ms` 평균을 내는 것을 확인했다([알림 — 알림 규칙](CLE-OBS/CLE-OBS-NOTIFY-RULES.md)). 그래서 「알림 규칙」 행도 같은 이름으로 맞췄다.
- 노드 통계의 평균(`node_execution.duration_ms` 평균. `completed` 한정이 아니다)도 같은 이름을 쓴다. 입력 대기 노드는 재개할 때 대기 시간까지 들어간다.
- 값 · 계산식 · 필드 이름(`avgExecutionTime` · `avgDurationMs` · `AlertRule.type` 의 `duration`)은 바꾸지 않았다.
- 옛 이름을 그대로 두는 안은 택하지 않았다. 실행 화면의 「실행 시간」과 기준이 갈리는 문제가 남는다.

### 「알림 설정」 정의를 넓혔다

결정일: 2026-11-20

알림 설정에 유형별 인앱(벨) 키(NERV Task `CLE-T-EJFQ1Y`)와 일일 요약 메일 키(NERV Task `CLE-T-BAXAN4`)가 생겼다. 옛 정의는 이메일 수신 여부만 적어 두 키를 담지 못했다. 그래서 정의에 두 키와 기본값을 더했다. 키 목록과 화면은 [알림 설정과 이메일](CLE-OBS/CLE-OBS-NOTIFY-SETTINGS.md) 이 정하므로 기준 문서도 그 문서로 바꿨다.
