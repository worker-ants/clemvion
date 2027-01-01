import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  collectTsFiles,
  stripComments,
  toPosixRelative,
} from '../../../common/__test-utils__/source-scan';
import { CONVERSATION_META_NODE_TYPES } from '../../../modules/execution-engine/ai-conversation-helpers';
import { SOP_AGENT_NODE_TYPE } from '../../../modules/execution-engine/utils/sop-agent-engine';
import { ALL_NODE_COMPONENTS } from '../..';
import type { NodeComponentMetadata } from '../../core/node-component.interface';

/**
 * 노드 정의에 선언한 능력(`supportsConversation` · `supportsLastTurnRetry`)을 실제로 그 일을 하는 코드와 맞춘다
 * (CLE-NODE-ARCH 「노드 정의 속성」). 선언만 빠지면 재개 체크포인트가 저장되지 않거나 에러 줄에 [다시 시도] 가 뜨지
 * 않는다. 재시도 상태를 남기지 않는 노드에 선언하면 눌러도 명령이 거절된다(CLE-EXEC-STATE-RETRY).
 *
 * `_retryState` 는 `_retryState: …` 로 쓴 자리만 찾는다. 계산된 키나 스프레드로 실으면 찾지 못한다.
 */
const NODES_ROOT = join(__dirname, '../..');

function nodeTypesDeclaring(
  capability: keyof Pick<
    NodeComponentMetadata,
    'supportsConversation' | 'supportsLastTurnRetry'
  >,
): string[] {
  return ALL_NODE_COMPONENTS.filter(
    (component) => component.metadata[capability] === true,
  )
    .map((component) => component.metadata.type)
    .sort();
}

/** `_retryState` 를 객체에 싣는 노드 폴더(`nodes/<분류>/<노드>`)를 노드 타입으로 바꾼다. */
function nodeTypesWritingRetryState(): string[] {
  const folders = collectTsFiles(NODES_ROOT)
    .filter((file) =>
      /\b_retryState\s*:/.test(stripComments(readFileSync(file, 'utf8'))),
    )
    .map((file) => {
      const [, folder] = toPosixRelative(NODES_ROOT, file).split('/');
      return folder;
    });
  return [...new Set(folders)]
    .map((folder) => folder.replace(/-/g, '_'))
    .sort();
}

describe('노드 정의에 선언한 능력', () => {
  it('대화 노드는 AI 에이전트 · 정보 추출기 · SOP 에이전트다', () => {
    expect(nodeTypesDeclaring('supportsConversation')).toEqual([
      'ai_agent',
      'information_extractor',
      'sop_agent',
    ]);
  });

  it('마지막 턴 재시도를 받는다고 선언한 노드는 _retryState 를 남기는 노드와 같다', () => {
    const writing = nodeTypesWritingRetryState();
    // 훑기가 아무것도 찾지 못하면 빈 목록끼리 같아 통과한다.
    expect(writing).toEqual(['ai_agent', 'sop_agent']);
    expect(nodeTypesDeclaring('supportsLastTurnRetry')).toEqual(writing);
  });

  it('엔진이 대화의 누적치를 저장하는 노드는 SOP 에이전트를 뺀 대화 노드와 같다', () => {
    expect(
      [...CONVERSATION_META_NODE_TYPES, SOP_AGENT_NODE_TYPE].sort(),
    ).toEqual(nodeTypesDeclaring('supportsConversation'));
  });
});
