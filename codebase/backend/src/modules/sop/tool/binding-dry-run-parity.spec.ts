import { listAllCafe24Operations } from '../../../nodes/integration/cafe24/metadata';
import { listAllMakeshopOperations } from '../../../nodes/integration/makeshop/metadata';
import {
  IntegrationOps,
  type IntegrationOpsOptions,
} from '../../../nodes/integration/_ops/integration-ops';
import { isOpFailure } from '../../../nodes/integration/_ops/integration-ops.types';
import type { ProcedureBookBinding } from '../book';
import { createBindingOperationLookup } from '../book/procedure-book-binding-metadata';
import { createBindingResolver } from './binding-adapters';

/**
 * 읽기 계약을 dry-run 으로 부를 때 어댑터가 미리 아는 모의 여부(`mocksReadInDryRun`)와 실행 층이 정하는 모의 여부의 대조.
 * 소유자 사전 조회가 모의로 끝나면 실행기는 이 값으로 주 호출을 이어 갈지 정한다(NERV `CLE-SOP-TOOL-OWNER`). 둘이
 * 어긋나면 소유자를 확인하지 못한 주 호출이 실제로 나간다.
 *
 * 워크플로우 바인딩은 뺀다. 실행 층을 거치지 않고 dry-run 에서는 늘 모의다(`workflow-binding.spec.ts`).
 */

/** 모의 여부는 요청을 보내기 전에 정해져서 클라이언트를 부르지 않는다. */
const ops = new IntegrationOps({
  cafe24Client: {},
  makeshopClient: {},
  mcpClient: {},
} as unknown as IntegrationOpsOptions);
const resolve = createBindingResolver(createBindingOperationLookup(ops));

const ACTION_KEY = {
  executionId: 'e-1',
  nodeId: 'n-1',
  caseId: 'c-1',
  pendingActionId: 'p-1',
};

const http = (method: string): ProcedureBookBinding =>
  ({ service: 'http', method, path: '/x' }) as ProcedureBookBinding;

const BINDINGS: ProcedureBookBinding[] = [
  ...['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].map(http),
  {
    service: 'email',
    params: { to: ['a@shop.example'], subject: 's', text: 't' },
  },
  { service: 'webhook', params: { body: {} } },
  { service: 'mcp', operation: 'find', inputSchema: { type: 'object' } },
  ...listAllCafe24Operations().map(({ operation }) => ({
    service: 'cafe24' as const,
    operation: operation.id,
  })),
  ...listAllMakeshopOperations().map(({ operation }) => ({
    service: 'makeshop' as const,
    operation: operation.id,
  })),
];

/** 읽기 계약의 주 호출을 dry-run 으로 시작했을 때 실행 층이 모의로 대신하는가. */
function mockedByOps(binding: ProcedureBookBinding): boolean {
  const target = resolve(binding)!.buildTarget(
    { inputFields: new Set(), input: {}, principalUserId: null },
    // 이메일 · 웹훅은 읽기 계약에 묶이지 않지만 요청을 만들려면 실행 키가 있어야 한다.
    { write: false, actionKey: ACTION_KEY },
  );
  if (target.service === 'workflow') {
    throw new Error('워크플로우 바인딩은 실행 층을 거치지 않는다');
  }
  const call = ops.begin(target, {
    nodeExecutionId: 'ne-1',
    workflowId: 'wf-1',
    nodeId: 'node-1',
    dryRun: 'writes',
  });
  if (isOpFailure(call)) throw new Error(`begin failed: ${call.code}`);
  return call.shouldMock();
}

const nameOf = (binding: ProcedureBookBinding): string =>
  `${binding.service} ${resolve(binding)!.operation}`;

describe('읽기 계약의 dry-run 모의 판정', () => {
  it('어댑터와 실행 층이 모든 서비스의 모든 operation 에서 같다', () => {
    const differing = BINDINGS.filter(
      (binding) => resolve(binding)!.mocksReadInDryRun !== mockedByOps(binding),
    ).map(nameOf);
    expect(differing).toEqual([]);
  });

  it('모의로 대신하는 것과 실제로 부르는 것이 모두 표본에 있다', () => {
    const mocked = new Set(
      BINDINGS.filter(mockedByOps).map((binding) => binding.service),
    );
    const real = new Set(
      BINDINGS.filter((binding) => !mockedByOps(binding)).map(
        (binding) => binding.service,
      ),
    );
    expect([...mocked].sort()).toEqual([
      'cafe24',
      'email',
      'http',
      'makeshop',
      'mcp',
      'webhook',
    ]);
    expect([...real].sort()).toEqual(['cafe24', 'http', 'makeshop']);
  });
});
