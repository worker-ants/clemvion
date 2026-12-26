import type { ProcedureBookBinding } from '../book';
import type { BindingOperationLookup } from '../book/procedure-book-binding-operations';
import type { BindingAdapter, ResolvedBinding } from './binding-adapter';
import { emailBindingAdapter } from './email-binding';
import { httpBindingAdapter } from './http-binding';
import { mcpBindingAdapter } from './mcp-binding';
import { operationBindingAdapter } from './operation-binding';
import { webhookBindingAdapter } from './webhook-binding';
import { workflowBindingAdapter } from './workflow-binding';

/** 바인딩 종류마다 어댑터 하나. 서비스를 더하면 여기에 어댑터가 없다는 타입 오류가 난다. */
type BindingAdapters = {
  readonly [S in ProcedureBookBinding['service']]: BindingAdapter<
    Extract<ProcedureBookBinding, { service: S }>
  >;
};

/**
 * 바인딩을 그 서비스의 어댑터로 푸는 함수를 만든다.
 *
 * @param operations Cafe24 · MakeShop operation 의 입력 필드와 부수효과. 승인 검사와 같은 메타데이터다.
 * @returns 바인딩이 가리키는 operation 이 없으면 null 을 돌려주는 함수.
 */
export function createBindingResolver(
  operations: BindingOperationLookup,
): (binding: ProcedureBookBinding) => ResolvedBinding | null {
  const adapters: BindingAdapters = {
    http: httpBindingAdapter,
    cafe24: operationBindingAdapter(operations, {
      checksScope: true,
      // 쓰기의 주 호출은 429 에 다시 보내지 않는다. 다시 보낼지는 실행 키로 다시 부르는 쪽이 정한다
      // (`CLE-SOP-TOOL-SERVICE` 「Cafe24 쓰기 계약」).
      mainWriteContext: { rateLimitRetry: 'off' },
    }),
    // MakeShop 연결은 권한 범위를 보지 않는다. 쓰기는 2단계가 막아 보내지 않는다.
    makeshop: operationBindingAdapter(operations, {
      checksScope: false,
      mainWriteContext: {},
    }),
    email: emailBindingAdapter,
    webhook: webhookBindingAdapter,
    mcp: mcpBindingAdapter,
    workflow: workflowBindingAdapter,
  };
  return (binding) => {
    // 서비스와 어댑터의 짝은 `BindingAdapters` 가 지킨다. 유니온으로는 그 짝이 드러나지 않아 여기서 한 번만 넓힌다.
    const adapter = adapters[
      binding.service
    ] as BindingAdapter<ProcedureBookBinding>;
    return adapter(binding);
  };
}
