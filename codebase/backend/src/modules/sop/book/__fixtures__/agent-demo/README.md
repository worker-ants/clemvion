# agent-demo 정의 픽스처

agent-demo 저장소의 `data/` 아래 파일 네 개를 고치지 않고 그대로 옮겼다(커밋 `2bf41b0`, 2026-10-29).

| 파일 | agent-demo 경로 | 담긴 것 |
| --- | --- | --- |
| `models/cs.yaml` | `data/models/cs.yaml` | 절차 27개 (`models`) |
| `ontology/domain.yaml` | `data/ontology/domain.yaml` | 개념 체계 (`ontology`) |
| `tools/catalog.yaml` | `data/tools/catalog.yaml` | 도구 계약 22개 (`tools`) |
| `knowledge/docs.yaml` | `data/knowledge/docs.yaml` | 안내 문서 10개 (`knowledge`) |

`procedure-book-yaml.spec.ts` 의 「agent-demo 데이터 왕복」 테스트가 이 파일들을 가져왔다가 내보내고 다시 가져와 같은 정의가 나오는지 본다(NERV `CLE-SOP-BOOK` REQ-SOPBOOK-008 · 009).

파일을 고치면 왕복 테스트의 개수 · ID 기대값도 함께 고친다. agent-demo 쪽 데이터가 바뀌어도 이 사본은 따라 바꾸지 않는다.
