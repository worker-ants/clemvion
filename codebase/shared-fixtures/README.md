# 공유 테스트 픽스처

여러 스택(백엔드 · 에디터 · 웹채팅 위젯)이 같은 규칙을 각자 구현할 때 그 테스트들이 함께 읽는 기대값이다.
규칙을 한쪽만 고치면 다른 쪽 테스트가 실패해서 구현이 어긋난 채로 머지되지 않는다.

이 폴더는 테스트만 읽는다. 앱 코드가 import 하지 않고 빌드 산출물에도 들어가지 않는다.
워크스페이스 패키지가 아니라서 `pnpm-workspace.yaml` · Dockerfile 에 등록하지 않는다.

## 파일

| 파일 | 규칙 | 읽는 테스트 |
| --- | --- | --- |
| `chart/colors.json` | 차트 `colors` 허용 형식(CLE-NODE-CHART REQ-CHART-020). `accepted` 는 그대로 남고, `trimmed` 는 앞뒤 공백을 지운 값이 남고, `rejected` 는 버려지는 값이다 | `codebase/frontend/src/components/editor/run-results/__tests__/chart-series.test.ts`, `codebase/channel-web-chat/src/lib/presentation.test.ts` |
| `chart/series.json` | 다중 시리즈 묶음(CLE-NODE-CHART 「시리즈와 색」 · 실행 로직 2 · 3단계). `render` 는 렌더러가 그리는 모양, `sum` 은 백엔드가 `groupBy` · `sum` 으로 집계한 결과다 | 위 에디터 테스트, 에디터 설정 화면 Preview 의 집계 사본 테스트 `codebase/frontend/src/components/editor/settings-panel/node-configs/__tests__/chart-preview-data.test.ts`(`sum` 만 읽는다), `codebase/channel-web-chat/src/lib/chart-model.test.ts`, `codebase/backend/src/nodes/presentation/chart/chart.handler.spec.ts` |
| `chart/aggregation.json` | 데이터 고르기 · 집계(CLE-NODE-CHART 실행 로직 1~3단계). `data` 는 백엔드 `ChartHandler` 가 같은 `input` · `config` 로 낸 `output.data` 다 | `codebase/backend/src/nodes/presentation/chart/chart.handler.spec.ts`, 에디터 설정 화면 Preview 의 집계 사본 테스트 `codebase/frontend/src/components/editor/settings-panel/node-configs/__tests__/chart-preview-data.test.ts` |
| `sop/number-text.json` | SOP 필요 값의 수로 읽는 글(CLE-SOP-TURN-VALID-CHECK 「수 표기」). `accepted` 는 글과 읽은 수의 쌍이고 `rejected` 는 수로 읽지 않는 글이다 | `codebase/backend/src/modules/sop/book/procedure-book-need-value.spec.ts`, `codebase/backend/src/modules/sop/llm/sop-llm.output.spec.ts`, `codebase/channel-web-chat/src/lib/sop-prompts.test.ts`, `codebase/frontend/src/lib/conversation/__tests__/sop-prompts.test.ts` |
| `ports/dynamic-ports.json` | 노드 설정에 따른 출력 포트 목록(CLE-NODE-ARCH 「포트 정의 (PortDef)」). 포트 ID · 라벨 · 종류 · 순서를 본다. 포트 묶음 이름(에디터)과 사용자가 적은 포트인지(백엔드)는 한쪽에만 있어서 보지 않는다 | `codebase/backend/src/modules/workflow-assistant/tools/resolve-dynamic-ports.spec.ts` · `codebase/frontend/src/lib/node-definitions/__tests__/resolve-dynamic-ports.test.ts` |
| `notifications/message-codes.json` | 화면이 현재 언어로 문구를 고르는 알림의 문구 코드와 끼울 값의 이름(CLE-OBS-NOTIFY-INBOX 「화면 문구」) | `codebase/backend/src/modules/notifications/notification-message-codes.spec.ts` · `codebase/backend/src/modules/workspaces/workspace-invitations.service.spec.ts` · `codebase/frontend/src/lib/notifications/__tests__/text.test.ts` |

웹채팅 위젯의 차트 테스트는 `codebase/channel-web-chat/src/test-support/chart-fixtures.ts` 를, 백엔드의 SOP 테스트는 `codebase/backend/src/modules/sop/runner/__tests__/number-text-cases.ts` 를 거쳐 읽는다.

## 형식

세 스택은 런타임이 달라 로더와 타입을 따로 둔다. 아래 형식을 바꾸면 그 타입 선언(에디터 `chart-series.test.ts`,
위젯 `chart-fixtures.ts`, 백엔드 `chart.handler.spec.ts` 의 `SharedSeriesCase` · `SharedAggregationCase`, 에디터 `chart-preview-data.test.ts`, `sop/number-text.json` 은 위 표의 테스트와 백엔드 `number-text-cases.ts`, `ports/dynamic-ports.json` 은 위 표의 두 테스트, `notifications/message-codes.json` 은 위 표의 세 테스트)을 함께 고친다.

`chart/colors.json`

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `maxLength` | number | 앞뒤 공백을 지운 뒤 허용하는 최대 길이. `accepted` 의 가장 긴 값과 같고 `rejected` 에 한 글자 더 긴 값이 있다 |
| `accepted` | string[] | 그대로 남는 값 |
| `trimmed` | [입력, 남는 값][] | 앞뒤 공백을 지운 값이 남는 입력 |
| `rejected` | unknown[] | 버려지는 값. 문자열이 아닌 값도 들어 있다 |

`chart/series.json` 의 `cases[]`

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `name` | string | 사례 이름. 테스트 제목에 쓴다 |
| `points` | `{ x, y?, series? }[]` | 렌더러 입력(Chart `output.data` · `render_chart` `data`). 백엔드는 같은 값으로 행을 만든다 |
| `render.x` | unknown[] | X 카테고리 순서 |
| `render.series` | string[] | 시리즈 이름 순서. 시리즈가 없으면 빈 배열(단일 시리즈)이고 백엔드는 이때 `groupBy` 를 두지 않는다 |
| `render.values` | (number \| null)[][] | `values[i][j]` 는 i 번째 시리즈의 j 번째 X 값. 포인트가 없으면 null |
| `sum` | `{ x, y, series? }[]` | 백엔드가 `groupBy` · `yAxis.aggregation=sum` 으로 집계한 `output.data` |

`chart/aggregation.json` 의 `cases[]`

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `name` | string | 사례 이름. 테스트 제목에 쓴다 |
| `input` | unknown | Chart 노드 입력 |
| `config` | object | Chart 설정(`chartType` · `dataField` · `xAxis` · `yAxis` · `groupBy`). 저장된 호환 키 `dataSource` 는 넣지 않는다. 설정 화면 Preview 는 그 값이 있으면 미리 그리지 않는다 |
| `data` | `{ x, y?, series? }[]` | 백엔드 `ChartHandler` 의 `output.data`. 기대값은 백엔드에서 실측해 적고 프런트 결과에 맞추지 않는다 |

`sop/number-text.json`

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `accepted` | [글, 수][] | 수로 읽는 글과 읽은 수 |
| `rejected` | string[] | 수로 읽지 않는 글. 빈 글과 공백만 있는 글은 읽는 곳마다 처리가 달라서 넣지 않는다 |

`ports/dynamic-ports.json`

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `nodes` | `{ [노드 유형]: { dynamicPorts?, outputs } }` | 사례가 쓰는 노드의 포트 선언. 백엔드 노드 정의와 다르면 백엔드 테스트가 실패한다 |
| `cases[].name` | string | 사례 이름. 테스트 제목에 쓴다 |
| `cases[].node` | string | `nodes` 의 노드 유형 |
| `cases[].config` | object | 노드 설정 |
| `cases[].ports` | [포트 ID, 라벨, 종류][] | 화면에 보이는 순서로 적은 포트 |

`notifications/message-codes.json`

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `codes` | `{ [문구 코드]: string[] }` | 서버가 저장하는 문구 코드와 그 문구에 끼울 값의 이름 |

백엔드 테스트는 `colors.json` 을 읽지 않는다. 색은 렌더러가 거르고 백엔드는 `colors` 를 그대로 넘긴다.

## 고칠 때

- 규칙을 바꾸면 픽스처를 먼저 고치고 세 스택 테스트를 모두 돌린다. 한 스택만 통과하면 나머지 구현을 맞춘다.
- 새 파일을 더하면 위 표와 그 파일을 읽는 스택의 CI 경로 필터(`.github/workflows/{backend,frontend,web-chat}-checks.yml` 의 `pathspecs`)를 함께 고친다. 픽스처만 바꾼 PR 에서도 대조가 돌게 하기 위해서다.
- 각 JSON 의 `$comment` 가 필드 뜻을 설명한다. 테스트는 `$comment` 를 읽지 않는다.
