import { MakeshopHandler } from './makeshop.handler';
import { NodeComponent } from '../../core/node-component.interface';
import {
  makeshopNodeConfigSchema,
  makeshopNodeMetadata,
  makeshopNodeOutputSchema,
  makeshopNodePorts,
} from './makeshop.schema';
import {
  type PublicMakeshopExtras,
  buildMakeshopExtras,
} from './metadata/public-meta';
import { IntegrationOps } from '../_ops/integration-ops';

// 공개 부가 정보의 `effect` 는 실행 층 `describe` 값이다. 메타데이터만 보므로 클라이언트 없이 만든다.
const describer = new IntegrationOps();
// 메타데이터에서만 만드는 값이라 처음 한 번 만들고 요청마다 같은 객체를 돌려준다.
let publicExtras: PublicMakeshopExtras | undefined;

export const makeshopNodeComponent: NodeComponent = {
  metadata: makeshopNodeMetadata,
  ports: makeshopNodePorts,
  configSchema: makeshopNodeConfigSchema,
  outputSchema: makeshopNodeOutputSchema,
  createHandler: (deps) => {
    // `makeshopApiClient` is optional on HandlerDependencies for legacy / test
    // wiring; in production it MUST be injected (ExecutionEngineModule imports
    // MakeshopModule). Fail fast at registration rather than throwing a
    // confusing TypeError on the first makeshop node execution.
    if (!deps.makeshopApiClient) {
      throw new Error(
        'MakeshopApiClient is not injected — MakeshopModule import is missing from the module wiring',
      );
    }
    return new MakeshopHandler(
      deps.integrationsService,
      deps.makeshopApiClient,
    );
  },
  // Ships the (resource, operation) catalog to the frontend so the dynamic
  // form can render Operation select + typed Fields without an extra round
  // trip. `method` / `path` are intentionally stripped — see public-meta.ts.
  extras: () =>
    (publicExtras ??= buildMakeshopExtras((id) =>
      describer.describe('makeshop', id),
    )),
};
