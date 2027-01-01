import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  collectTsFiles,
  stripComments,
  toPosixRelative,
} from '../../../common/__test-utils__/source-scan';
import { SOP_AGENT_NODE_TYPE } from '../../../modules/execution-engine/utils/sop-agent-engine';
import { ALL_NODE_COMPONENTS } from '../..';

/**
 * 편집기가 노드 종류만 보고 판단하는 능력 두 가지를 백엔드와 맞춘다. 대화 노드인지와 마지막 턴 재시도를 받는지다.
 *
 * 노드 정의 API 의 메타데이터에 이 두 능력이 없어 프런트엔드가 `codebase/frontend/src/lib/node-definitions/
 * node-types.ts` 에 사본을 둔다(메타데이터로 옮기는 일은 CLE-T-2CV3J1). 백엔드에만 노드를 더하면 그 사본이 조용히
 * 낡는다. 그러면 새 노드의 에러 줄에 [다시 시도] 가 뜨지 않는다. 반대로 재시도 상태를 남기지 않는 노드에 뜨면 명령이
 * 거절된다(CLE-EXEC-STATE-RETRY). 프런트 소스를 글자로 읽는 방식은 `modules/integrations/node-integration-refs.spec.ts`
 * 와 같다.
 *
 * 백엔드 안의 두 목록도 여기서 대조한다. 대화의 누적치를 엔진이 저장하는 노드와 재개 체크포인트를 허용하는 노드다.
 *
 * `_retryState` 는 `_retryState: …` 로 쓴 자리만 찾는다. 계산된 키나 스프레드로 실으면 찾지 못한다.
 */
const SRC_ROOT = join(__dirname, '../../..');
const NODES_ROOT = join(SRC_ROOT, 'nodes');

const read = (path: string): string =>
  stripComments(readFileSync(path, 'utf8'));

/**
 * `<name> = new Set([...])` 의 원소. 문자열 리터럴은 그대로, 상수 이름은 `constants` 에서 값을 찾는다. 모양이
 * 바뀌었거나 값을 모르는 원소가 있으면 던진다.
 */
function nodeTypeSet(
  source: string,
  name: string,
  constants: Record<string, string>,
): string[] {
  const literal = new RegExp(
    `\\b${name}\\b[^=]*=\\s*new Set\\(\\[([^\\]]*)\\]\\)`,
  ).exec(source);
  if (!literal) throw new Error(`${name} 의 new Set([...]) 를 찾지 못했다`);
  return literal[1]
    .split(',')
    .map((element) => element.trim())
    .filter((element) => element !== '')
    .map((element) => {
      const value = /^(['"])(\w+)\1$/.exec(element)?.[2] ?? constants[element];
      if (!value) throw new Error(`${name} 의 원소 ${element} 값을 모른다`);
      return value;
    })
    .sort();
}

/** `_retryState` 를 객체에 싣는 노드 폴더(`nodes/<분류>/<노드>`)를 노드 타입으로 바꾼다. */
function nodeTypesWritingRetryState(): string[] {
  const folders = collectTsFiles(NODES_ROOT)
    .filter((file) => /\b_retryState\s*:/.test(read(file)))
    .map((file) => {
      const [, folder] = toPosixRelative(NODES_ROOT, file).split('/');
      return folder;
    });
  return [...new Set(folders)]
    .map((folder) => folder.replace(/-/g, '_'))
    .sort();
}

describe('노드 능력 목록 ↔ 프런트엔드 사본', () => {
  // CI 가 이 파일만 바꾼 PR 에서도 이 테스트를 돌리는지 `.claude/tests/test_cross_stack_reads_ci_coverage.py` 가
  // 아래 경로를 읽어 확인한다.
  const frontend = read(
    join(
      __dirname,
      '../../../../../frontend/src/lib/node-definitions/node-types.ts',
    ),
  );
  const frontendConstants = Object.fromEntries(
    [...frontend.matchAll(/const (\w+) = "(\w+)"/g)].map((m) => [m[1], m[2]]),
  );
  const registered = ALL_NODE_COMPONENTS.map(
    (component) => component.metadata.type,
  );

  it('마지막 턴 재시도를 받는 노드는 _retryState 를 남기는 노드와 같다', () => {
    const backend = nodeTypesWritingRetryState();
    // 노드 폴더가 아닌 곳(공용 폴더)에서 만들기 시작하면 어느 노드인지 알 수 없어 여기서 실패한다.
    expect(registered).toEqual(expect.arrayContaining(backend));
    expect(
      nodeTypeSet(frontend, 'LAST_TURN_RETRY_NODE_TYPES', frontendConstants),
    ).toEqual(backend);
  });

  const engine = read(
    join(SRC_ROOT, 'modules/execution-engine/execution-engine.service.ts'),
  );

  it('엔진이 대화의 누적치를 저장하는 노드는 SOP 에이전트를 뺀 재개 체크포인트 허용 노드와 같다', () => {
    const helpers = read(
      join(SRC_ROOT, 'modules/execution-engine/ai-conversation-helpers.ts'),
    );
    expect(
      [
        ...nodeTypeSet(helpers, 'CONVERSATION_META_NODE_TYPES', {}),
        SOP_AGENT_NODE_TYPE,
      ].sort(),
    ).toEqual(
      nodeTypeSet(engine, 'CHECKPOINT_ELIGIBLE_NODE_TYPES', {
        SOP_AGENT_NODE_TYPE,
      }),
    );
  });

  it('대화 노드는 엔진이 재개 체크포인트를 허용하는 노드와 같다', () => {
    expect(
      nodeTypeSet(frontend, 'CONVERSATION_NODE_TYPES', frontendConstants),
    ).toEqual(
      nodeTypeSet(engine, 'CHECKPOINT_ELIGIBLE_NODE_TYPES', {
        SOP_AGENT_NODE_TYPE,
      }),
    );
  });
});
