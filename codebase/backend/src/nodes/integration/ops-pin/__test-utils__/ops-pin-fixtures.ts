/**
 * 통합 operation 실행 층 추출([CLE-NODE-INT-COMMON-OPS] 「옮기는 순서」 1단계) 전 동작 고정 테스트의 공용 도우미.
 *
 * 고정 테스트는 노드 핸들러 · 브리지 · HTTP 노드의 공개 표면(`execute` · `buildTools`)만 부른다.
 * 실행 층으로 코드를 옮긴 뒤에도 기대값을 바꾸지 않고 같은 테스트가 통과해야 한다.
 *
 * 주의: 이 파일은 `.spec.ts` 가 아니어서 `dry-run-state-changing-get.spec.ts` 의 호출 지점 스캔에 잡힌다.
 * 벤더 dry-run 판정 함수(`is*DryRunMocked` · `isDryRunMockedOperation`)를 여기서 부르지 않는다.
 */
import type { Integration } from '../../../../modules/integrations/entities/integration.entity';
import type {
  ExecutionContext,
  NodeHandlerOutput,
} from '../../../core/node-handler.interface';
import type { IntegrationsServiceMock } from '../../../../modules/integrations/__test-utils__/integrations-service.mock';
import { createEmptyConversationThread } from '../../../../shared/conversation-thread/conversation-thread.types';
import {
  listAllCafe24Operations,
  scopeForOperation,
} from '../../cafe24/metadata/index';
import { ServerAbortReason } from '../../../../modules/execution-engine/server-abort';
import {
  ExecutionTimeLimitError,
  ServerShutdownInterruptedError,
} from '../../../../modules/execution-engine/workflow-errors';

/** 고정 시각. `Date.now` 를 이 값으로 묶어 `durationMs` 를 0 으로 만든다. */
export const PINNED_NOW = 1_767_225_600_000;

export const PIN_WORKSPACE_ID = 'ws-pin';
export const PIN_WORKFLOW_ID = 'wf-pin';
export const PIN_NODE_EXECUTION_ID = 'ne-pin';
export const PIN_NODE_ID = 'node-pin';
export const PIN_EXECUTION_ID = 'exec-pin';

/** 노드 실행 맥락. 활동 로그가 남는 기본 조건(`nodeExecutionId` · `workflowId`)을 채운다. */
export function makeNodeContext(
  overrides: Partial<ExecutionContext> = {},
  variables: Record<string, unknown> = {},
): ExecutionContext {
  return {
    executionId: PIN_EXECUTION_ID,
    workflowId: PIN_WORKFLOW_ID,
    nodeExecutionId: PIN_NODE_EXECUTION_ID,
    nodeId: PIN_NODE_ID,
    variables: { __workspaceId: PIN_WORKSPACE_ID, ...variables },
    nodeOutputCache: {},
    structuredOutputCache: {},
    engineResolvedConfigCache: {},
    conversationThread: createEmptyConversationThread(),
    recursionDepth: 0,
    ...overrides,
  };
}

/** dry-run 재실행 맥락. */
export function makeDryRunContext(
  overrides: Partial<ExecutionContext> = {},
): ExecutionContext {
  return makeNodeContext(overrides, { __dryRun: true });
}

/** Cafe24 메타데이터가 요구할 수 있는 권한 범위 전부. 브리지가 범위로 도구를 거르지 않게 한다. */
export const ALL_CAFE24_SCOPES: readonly string[] = Array.from(
  new Set(
    listAllCafe24Operations().map(({ resource, operation }) =>
      scopeForOperation(resource, operation),
    ),
  ),
);

/** 16자 id. 브리지 sid(`sanitizeSid`)가 id 를 그대로 쓴다. */
export const CAFE24_PIN_INTEGRATION_ID = 'c24pin0000000001';
export const MAKESHOP_PIN_INTEGRATION_ID = 'mkspin0000000001';
export const HTTP_PIN_INTEGRATION_ID = 'httppin000000001';

export function makeCafe24Integration(
  overrides: Partial<Integration> = {},
): Integration {
  return {
    id: CAFE24_PIN_INTEGRATION_ID,
    workspaceId: PIN_WORKSPACE_ID,
    serviceType: 'cafe24',
    name: 'Pin Cafe24',
    authType: 'oauth2',
    credentials: {
      mall_id: 'pinmall',
      app_type: 'public',
      access_token: 'pin-access',
      refresh_token: 'pin-refresh',
      scopes: [...ALL_CAFE24_SCOPES],
    },
    scope: 'personal',
    status: 'connected',
    statusReason: null,
    tokenExpiresAt: new Date(PINNED_NOW + 24 * 60 * 60 * 1000),
    ...overrides,
  } as Integration;
}

export function makeMakeshopIntegration(
  overrides: Partial<Integration> = {},
): Integration {
  return {
    id: MAKESHOP_PIN_INTEGRATION_ID,
    workspaceId: PIN_WORKSPACE_ID,
    serviceType: 'makeshop',
    name: 'Pin MakeShop',
    authType: 'oauth2',
    credentials: {
      shop_uid: 'pin_shop',
      access_token: 'pin-access',
      refresh_token: 'pin-refresh',
    },
    scope: 'personal',
    status: 'connected',
    statusReason: null,
    tokenExpiresAt: new Date(PINNED_NOW + 24 * 60 * 60 * 1000),
    ...overrides,
  } as Integration;
}

/** HTTP 통합. API 키를 헤더로 싣는다. */
export function makeHttpIntegration(
  overrides: Partial<Integration> = {},
): Integration {
  return {
    id: HTTP_PIN_INTEGRATION_ID,
    workspaceId: PIN_WORKSPACE_ID,
    serviceType: 'http',
    name: 'Pin HTTP',
    authType: 'api_key',
    credentials: {
      location: 'header',
      key_name: 'X-Pin-Key',
      value: 'pin-secret-value',
    },
    scope: 'personal',
    status: 'connected',
    statusReason: null,
    tokenExpiresAt: null,
    ...overrides,
  } as Integration;
}

interface FieldBearingOperation {
  requiredFields: readonly string[];
  fields: Record<string, { type?: string; enum?: readonly unknown[] }>;
  constraints?: ReadonlyArray<
    | { kind: 'oneOf' | 'allOrNone'; fields: readonly string[] }
    | { kind: 'implies'; if: string; then: readonly string[] }
    | {
        kind: 'impliesValue';
        if: string;
        value: unknown;
        then: readonly string[];
      }
  >;
}

/**
 * 선언된 필드 · 필수 필드 · 제약이 가리키는 필드를 모두 채운 인자.
 * 모두 채우면 oneOf · allOrNone · implies · impliesValue 제약을 전부 지킨다.
 * enum 이 있으면 첫 값을, 없으면 `'1'` 을 넣는다(경로 변수도 풀린다).
 */
export function fillAllFields(
  operation: FieldBearingOperation,
): Record<string, unknown> {
  const names = new Set<string>([
    ...Object.keys(operation.fields),
    ...operation.requiredFields,
  ]);
  for (const c of operation.constraints ?? []) {
    const linked: readonly string[] =
      'fields' in c ? c.fields : [c.if, ...c.then];
    for (const f of linked) names.add(f);
  }
  const out: Record<string, unknown> = {};
  for (const name of names) {
    const spec = operation.fields[name];
    out[name] = spec?.enum && spec.enum.length > 0 ? spec.enum[0] : '1';
  }
  return out;
}

/** 밖에서 풀 수 있는 약속. 브리지가 활동 로그 기록을 기다리는지 볼 때 쓴다. */
export function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** 대기 중인 마이크로태스크를 여러 번 비운다. */
export async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

/** 취소 신호로 fetch 가 끊겼을 때와 같은 이름의 에러. */
export function makeAbortError(): Error {
  const err = new Error('This operation was aborted');
  err.name = 'AbortError';
  return err;
}

/** 엔진이 시간 한도 · 안전 종료로 노드 신호를 끊을 때 싣는 이유. 이름이 `AbortError` 라 취소로 다룬다. */
export const SERVER_ABORT_KINDS = ['time_limit', 'shutdown'] as const;

export function makeServerAbortReason(
  kind: (typeof SERVER_ABORT_KINDS)[number],
): ServerAbortReason {
  return new ServerAbortReason(
    kind === 'time_limit'
      ? new ExecutionTimeLimitError(61_000, 60_000)
      : new ServerShutdownInterruptedError(),
  );
}

/** 활동 로그(`logUsage`)에 남은 행 목록. 호출 인자의 둘째 값이 행이다. */
export function rows(service: IntegrationsServiceMock): unknown[] {
  return service.logUsage.mock.calls.map((call) => call[1]);
}

/** 노드 `error` 포트 출력의 `error` 모양. */
export interface PinErrorOutput {
  code: string;
  message: string;
  details: Record<string, unknown>;
}

/** 노드 출력에서 `error` 를 꺼낸다. */
export function errorOf(out: NodeHandlerOutput): PinErrorOutput {
  return (out.output as { error: PinErrorOutput }).error;
}

/**
 * 실패 활동 로그 행. `Date.now` 를 {@link PINNED_NOW} 로 묶었으므로 `durationMs` 는 0 이다.
 * `api` 는 호출이 어느 엔드포인트였는지라 파일마다 넘긴다.
 */
export function failedRow(
  code: string,
  message: string,
  api: { method: string; path: string },
) {
  return {
    nodeExecutionId: PIN_NODE_EXECUTION_ID,
    workflowId: PIN_WORKFLOW_ID,
    status: 'failed',
    durationMs: 0,
    error: { code, message },
    api,
  };
}
