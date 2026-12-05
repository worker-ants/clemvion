import { Cafe24Handler } from './cafe24.handler';
import { NodeComponent } from '../../core/node-component.interface';
import {
  cafe24NodeConfigSchema,
  cafe24NodeMetadata,
  cafe24NodeOutputSchema,
  cafe24NodePorts,
} from './cafe24.schema';
import {
  buildCafe24Extras,
  type PublicCafe24Extras,
} from './metadata/public-meta';
import { IntegrationOps } from '../_ops/integration-ops';

// 공개 부가 정보의 `effect` · `responseFields` 는 실행 층 `describe` 값이다. 메타데이터만 보므로 클라이언트 없이 만든다.
const describer = new IntegrationOps();

// 컴파일 시점 데이터만 쓰므로 한 번만 만든다(MakeShop 과 같은 방식).
let publicExtras: PublicCafe24Extras | undefined;

export const cafe24NodeComponent: NodeComponent = {
  metadata: cafe24NodeMetadata,
  ports: cafe24NodePorts,
  configSchema: cafe24NodeConfigSchema,
  outputSchema: cafe24NodeOutputSchema,
  createHandler: (deps) => {
    // `cafe24ApiClient` is optional on HandlerDependencies for legacy /
    // test wiring; in production it MUST be injected (ExecutionEngineModule
    // imports Cafe24Module). Fail fast at registration rather than throwing
    // a confusing TypeError on the first cafe24 node execution.
    if (!deps.cafe24ApiClient) {
      throw new Error(
        'Cafe24ApiClient is not injected — Cafe24Module import is missing from the module wiring',
      );
    }
    return new Cafe24Handler(deps.integrationsService, deps.cafe24ApiClient);
  },
  // Ships the (resource, operation) catalog to the frontend so the dynamic
  // form can render Operation select + typed Fields without an extra round
  // trip. `method` / `path` are intentionally stripped — see public-meta.ts.
  extras: () =>
    (publicExtras ??= buildCafe24Extras((id) =>
      describer.describe('cafe24', id),
    )),
};
