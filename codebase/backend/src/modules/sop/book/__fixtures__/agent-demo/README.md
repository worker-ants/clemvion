# agent-demo 정의 픽스처

agent-demo 저장소의 `data/` 아래 파일 네 개를 고치지 않고 그대로 옮겼다(커밋 `2bf41b0`, 2026-10-29).

| 파일                   | agent-demo 경로             | 담긴 것                      |
| ---------------------- | --------------------------- | ---------------------------- |
| `models/cs.yaml`       | `data/models/cs.yaml`       | 절차 27개 (`models`)         |
| `ontology/domain.yaml` | `data/ontology/domain.yaml` | 개념 체계 (`ontology`)       |
| `tools/catalog.yaml`   | `data/tools/catalog.yaml`   | 도구 계약 22개 (`tools`)     |
| `knowledge/docs.yaml`  | `data/knowledge/docs.yaml`  | 안내 문서 10개 (`knowledge`) |

`procedure-book-yaml.spec.ts` 의 「agent-demo 데이터 왕복」 테스트가 이 파일들을 가져왔다가 내보내고 다시 가져와 같은 정의가 나오는지 본다(NERV `CLE-SOP-BOOK` REQ-SOPBOOK-008 · 009).

파일을 고치면 왕복 테스트의 개수 · ID 기대값도 함께 고친다. agent-demo 쪽 데이터가 바뀌어도 이 사본은 따라 바꾸지 않는다.

## builder 기대값 (`expected/builder-result.json`)

`procedure-book-agent-demo-parity.spec.ts` 가 쓰는 기대값이다. 위 네 파일을 agent-demo `SnapshotBuilder.preview()` 에 넣은 결과에서 발견(`issues`) · 상속을 푼 절차(`models`) · 시작 절차 ID(`entryModelIds`) · 개념 체계 인접 목록(`adjacency`)만 담았다. 테스트는 clemvion 의 정의 검사 · 컴파일 결과가 이 값과 같은지 본다(NERV `CLE-SOP-BOOK-CHECK`). 스펙이 일부러 agent-demo 와 다르게 정한 곳은 이 파일을 고치지 않고 테스트 안에서 이유와 함께 맞춘다.

같은 agent-demo 커밋(`2bf41b0`)의 저장소 루트에서 아래 스크립트를 `node_modules/.bin/tsx <스크립트> <출력 경로>` 로 돌려 만들었다.

```ts
import { readFileSync, writeFileSync } from 'node:fs';
import { parseAndMerge } from './packages/core/src/loader/yaml.ts';
import { SnapshotBuilder } from './packages/core/src/snapshot/builder.ts';

const files = [
  'ontology/domain.yaml',
  'models/cs.yaml',
  'tools/catalog.yaml',
  'knowledge/docs.yaml',
];
const bundle = parseAndMerge(
  files.map((f) => readFileSync(`data/${f}`, 'utf8')),
);
const { issues, snapshot } = new SnapshotBuilder().preview(bundle);
const out = {
  issues,
  models: snapshot.models,
  entryModelIds: snapshot.entryModelIds,
  adjacency: snapshot.adjacency,
};
writeFileSync(process.argv[2], JSON.stringify(out, null, 2) + '\n');
```

스크립트는 저장소 루트에 두고 돌린다(상대 경로가 루트 기준이다). 픽스처 YAML 을 고치면 이 파일도 다시 만든다.
