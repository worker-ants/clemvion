import { BadRequestException, type Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { assertNodeIntegrationRefsUsable } from '../integrations/node-integration-ref-check';
import {
  assertSopAgentConfigShapes,
  assertSopAgentConfigsSavable,
} from '../integrations/sop-agent-config-check';
import {
  assertImportedNodesSavable,
  assertNodesSavable,
} from './assert-nodes-savable';
import { assertWorkflowNodeConfigsSavable } from './workflow-node-save-check';

// 검사마다 무엇을 거절하는지는 각 파일의 시험이 본다. 여기서는 어떤 검사를 어떤 순서로 부르는지만 본다.
jest.mock('../integrations/node-integration-ref-check');
jest.mock('../integrations/sop-agent-config-check');
jest.mock('./workflow-node-save-check');

const manager = {} as EntityManager;
const logger = { warn: jest.fn() } as Pick<Logger, 'warn'>;
const nodes = [
  { nodeId: null, type: 'sop_agent', config: {}, fieldPrefix: '' },
];

const CHECKS = {
  refs: jest.mocked(assertNodeIntegrationRefsUsable),
  sopSave: jest.mocked(assertSopAgentConfigsSavable),
  sopImport: jest.mocked(assertSopAgentConfigShapes),
  workflow: jest.mocked(assertWorkflowNodeConfigsSavable),
};
type CheckName = keyof typeof CHECKS;

/** 부른 검사를 순서대로 모은다. `rejecting` 에 적은 검사는 거절한다. */
function trackChecks(rejecting: readonly CheckName[] = []): CheckName[] {
  const called: CheckName[] = [];
  for (const name of Object.keys(CHECKS) as CheckName[]) {
    const run = () => {
      called.push(name);
      if (rejecting.includes(name)) throw new BadRequestException(name);
    };
    CHECKS[name].mockReset();
    if (name === 'refs' || name === 'sopSave') {
      CHECKS[name].mockImplementation(async () => run());
    } else {
      CHECKS[name].mockImplementation(run);
    }
  }
  return called;
}

describe('assertNodesSavable (노드 생성 · 수정 · 캔버스 저장)', () => {
  const save = () =>
    assertNodesSavable(manager, logger, {
      workspaceId: 'ws-1',
      workflowAuthorId: 'author-1',
      saverId: 'user-1',
      nodes,
    });

  it('통합 참조를 먼저 보고 유형별 검증을 등록한 순서로 부른다', async () => {
    const called = trackChecks();
    await save();
    expect(called).toEqual(['refs', 'sopSave', 'workflow']);
    expect(CHECKS.refs).toHaveBeenCalledWith(manager, logger, {
      workspaceId: 'ws-1',
      workflowAuthorId: 'author-1',
      saverId: 'user-1',
      nodes,
    });
    expect(CHECKS.sopSave).toHaveBeenCalledWith(manager, {
      workspaceId: 'ws-1',
      nodes,
    });
    expect(CHECKS.workflow).toHaveBeenCalledWith(nodes);
  });

  // 통합 참조 검사를 통과하지 못한 통합의 서비스 유형이 드러나면 안 된다(CLE-NODE-SOP-CONFIG 「저장 검증」).
  it.each<[CheckName[], CheckName[]]>([
    [['refs', 'sopSave', 'workflow'], ['refs']],
    [
      ['sopSave', 'workflow'],
      ['refs', 'sopSave'],
    ],
    [['workflow'], ['refs', 'sopSave', 'workflow']],
  ])(
    '%j 가 거절하면 처음 걸린 검사의 응답만 낸다',
    async (rejecting, expected) => {
      const called = trackChecks(rejecting);
      await expect(save()).rejects.toThrow(rejecting[0]);
      expect(called).toEqual(expected);
    },
  );
});

describe('assertImportedNodesSavable (가져오기)', () => {
  it('통합 참조와 연결을 보지 않고 설정의 모양만 본다', () => {
    const called = trackChecks();
    assertImportedNodesSavable(nodes);
    expect(called).toEqual(['sopImport', 'workflow']);
    expect(CHECKS.sopImport).toHaveBeenCalledWith(nodes);
    expect(CHECKS.workflow).toHaveBeenCalledWith(nodes);
  });

  it('처음 걸린 검사의 응답만 낸다', () => {
    const called = trackChecks(['sopImport', 'workflow']);
    expect(() => assertImportedNodesSavable(nodes)).toThrow('sopImport');
    expect(called).toEqual(['sopImport']);
  });
});
