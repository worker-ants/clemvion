import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INPUT_WAIT_NODE_TYPES } from '@workflow/graph-warning-rules';
import { ALL_NODE_COMPONENTS } from '../index';

/**
 * 입력을 기다리는 노드 분류(`INPUT_WAIT_NODE_TYPES`)를 노드 코드와 대조한다(CLE-EXEC-AWAIT 「입력을 기다리는 노드」).
 * 새 노드 유형이 입력을 기다리기 시작했는데 분류에 없으면 부르기 전의 확인이 그 워크플로우를 통과시킨다. 그러면 자식을
 * 만든 뒤에야 실패하고 쓰기 계약은 결과를 알 수 없게 된다.
 */
const NODES_DIR = join(__dirname, '..');

/** 폴더(`<분류>/<유형>/`) 안의 코드가 `waiting_for_input` 상태를 내는 노드 유형 */
function typesThatEmitWaiting(): string[] {
  const typeOfFolder = new Map(
    ALL_NODE_COMPONENTS.map(({ metadata }) => [
      metadata.type.replace(/_/g, '-'),
      metadata.type,
    ]),
  );
  const types = readdirSync(NODES_DIR, { recursive: true, encoding: 'utf8' })
    .filter((file) => /^[^/]+\/[^/]+\/.*(?<!\.spec)\.ts$/.test(file))
    .filter((file) =>
      /status:\s*'waiting_for_input'/.test(
        readFileSync(join(NODES_DIR, file), 'utf8'),
      ),
    )
    .map((file) => {
      const type = typeOfFolder.get(file.split('/')[1]);
      if (!type) throw new Error(`${file} 에 맞는 노드 유형을 찾지 못했다`);
      return type;
    });
  return [...new Set(types)];
}

describe('입력을 기다리는 노드 분류 — 노드 코드와 대조', () => {
  it('대기 상태를 내는 유형과 분류가 같다', () => {
    expect(typesThatEmitWaiting().sort()).toEqual(
      [...INPUT_WAIT_NODE_TYPES].sort(),
    );
  });
});
