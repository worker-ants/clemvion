import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';

import { ROOT_ENTITIES } from '../../src/database/root-entities';
import { Integration } from '../../src/modules/integrations/entities/integration.entity';
import { IntegrationUsageLog } from '../../src/modules/integrations/entities/integration-usage-log.entity';
import { IntegrationsService } from '../../src/modules/integrations/integrations.service';
import { McpClientService } from '../../src/modules/mcp/mcp-client.service';
import { Node } from '../../src/modules/nodes/entities/node.entity';
import { ProcedureBookVersion } from '../../src/modules/sop/procedure-books/entities/procedure-book-version.entity';
import type { SopGuideSearch } from '../../src/modules/sop/tool/sop-guide-search';
import type { SopKnowledgeSearch } from '../../src/modules/sop/tool/sop-knowledge-search';
import { SopToolLedgerEntry } from '../../src/modules/sop/tool/sop-tool-call.entity';
import { SopToolContracts } from '../../src/modules/sop/tool/sop-tool-contracts';
import { SopToolExecutor } from '../../src/modules/sop/tool/sop-tool-executor';
import { SopToolLedger } from '../../src/modules/sop/tool/sop-tool-ledger';
import { SopToolWorkflows } from '../../src/modules/sop/tool/sop-tool-workflows';
import { SOP_TOOL_TARGET_LOCK_MS_DEFAULT } from '../../src/modules/sop/tool/sop-tool.config';
import type { SopActionKey } from '../../src/modules/sop/tool/sop-tool.types';
import { CallableWorkflowQuery } from '../../src/modules/workflows/callable-workflow.query';
import { Workflow } from '../../src/modules/workflows/entities/workflow.entity';
import { IntegrationOps } from '../../src/nodes/integration/_ops/integration-ops';
import { Cafe24ApiClient } from '../../src/nodes/integration/cafe24/cafe24-api.client';
import { MakeshopApiClient } from '../../src/nodes/integration/makeshop/makeshop-api.client';

/** 도구 e2e 가 호출에 싣는 SOP 노드 ID 와 요청 건 ID. 실행기는 실행 키를 만들 때만 쓰고 행을 찾지 않는다. */
export const SOP_NODE_ID = 'sop-node';
export const SOP_CASE_ID = 'case-1';

/** 위 두 ID 로 만든 실행 키. 같은 실행 안에서는 보류 action ID 로 호출을 가른다. */
export function sopActionKey(
  executionId: string,
  pendingActionId: string,
): SopActionKey {
  return {
    executionId,
    nodeId: SOP_NODE_ID,
    caseId: SOP_CASE_ID,
    pendingActionId,
  };
}

/**
 * e2e Postgres 에 붙는 DataSource 를 연다. 러너 프로세스가 제품 코드를 직접 조립하는 도구 e2e 가 쓴다.
 * 접속 값은 `createDbClient`(`helpers/db.ts`)와 같다.
 */
export async function openSopToolDataSource(): Promise<DataSource> {
  const dataSource = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST ?? 'postgres',
    port: Number(process.env.DB_PORT ?? '5432'),
    username: process.env.DB_USERNAME ?? 'clemvion',
    password: process.env.DB_PASSWORD ?? 'clemvion-e2e',
    database: process.env.DB_DATABASE ?? 'clemvion_e2e',
    entities: [...ROOT_ENTITIES],
    synchronize: false,
  });
  return dataSource.initialize();
}

/**
 * 시험이 쓰지 않기로 한 의존성 자리에 넣는 객체. 빈 객체(`{}`)와 달리 건드리는 순간 이름을 적어 던진다. 그래서 제품
 * 코드가 그 의존성을 새로 쓰기 시작하면 `undefined is not a function` 대신 무엇을 조립해야 하는지가 보인다.
 */
export function unusedDependency<T extends object>(name: string): T {
  return new Proxy({} as T, {
    get: (_target, property) => {
      // `await` · jest 출력이 객체를 들여다볼 때 읽는 이름은 사용으로 치지 않는다.
      if (typeof property === 'symbol' || property === 'then') return undefined;
      throw new Error(
        `${name}.${property} 를 썼다. 도구 e2e 조립(test/helpers/sop-tool-executor.ts)에 실제 의존성을 넣는다.`,
      );
    },
  });
}

/** 도구 e2e 가 쓰는 경로(통합 조회 · 자격 증명 복호화 · 활동 로그)에 필요한 저장소와 DataSource 만 실제로 넣는다. */
function buildIntegrationsService(dataSource: DataSource): IntegrationsService {
  return new IntegrationsService(
    dataSource.getRepository(Integration),
    dataSource.getRepository(IntegrationUsageLog),
    dataSource.getRepository(Node),
    unusedDependency('WorkspacesService'),
    unusedDependency('IntegrationOAuthService'),
    unusedDependency('AuditLogsService'),
    unusedDependency('McpTestConnectionService'),
    unusedDependency('IntegrationCacheBus'),
    dataSource,
    unusedDependency('IntegrationActionRequiredNotifier'),
    unusedDependency('McpToolListService'),
  );
}

export interface SopToolExecutorParts {
  /** 주면 Cafe24 · MakeShop 클라이언트를 이 `fetch` 로 조립한다. 없으면 쇼핑몰 바인딩을 부르지 못한다. */
  shopFetch?: typeof fetch;
  /** 안내 문서 검색. 검색을 부르는 e2e 만 넣는다. */
  guides?: SopGuideSearch;
  /** 지식 저장소 검색. 저장소를 찾는 e2e 만 넣는다. */
  knowledge?: SopKnowledgeSearch;
  /** MCP 클라이언트. MCP 바인딩을 부르는 e2e 만 넣는다({@link buildMcpClient}). */
  mcpClient?: McpClientService;
}

/** 배포 설정과 같은 한도의 MCP 클라이언트. `allowInsecureUrl` 을 켜면 loopback 의 가짜 서버에 http 로 연결한다. */
export function buildMcpClient({
  allowInsecureUrl = false,
}: { allowInsecureUrl?: boolean } = {}): McpClientService {
  return new McpClientService(new ConfigService({ mcp: { allowInsecureUrl } }));
}

/** 실제 Postgres · 실제 실행 층 · 실제 호출 원장으로 도구 실행기를 조립한다. `ops` 는 호출을 엿볼 때 쓴다. */
export function buildSopToolExecutor(
  dataSource: DataSource,
  { shopFetch, guides, knowledge, mcpClient }: SopToolExecutorParts = {},
): { executor: SopToolExecutor; ops: IntegrationOps } {
  const integrationsService = buildIntegrationsService(dataSource);
  const ops = new IntegrationOps({
    integrationsService,
    ...(shopFetch ? buildShopClients(dataSource, shopFetch) : {}),
    mcpClient,
  });
  const executor = new SopToolExecutor(
    new SopToolContracts(dataSource.getRepository(ProcedureBookVersion)),
    ops,
    integrationsService,
    new SopToolLedger(
      dataSource.getRepository(SopToolLedgerEntry),
      SOP_TOOL_TARGET_LOCK_MS_DEFAULT,
    ),
    guides ?? unusedDependency('SopGuideSearch'),
    knowledge ?? unusedDependency('SopKnowledgeSearch'),
    new SopToolWorkflows(
      new CallableWorkflowQuery(
        dataSource.getRepository(Workflow),
        dataSource.getRepository(Node),
      ),
    ),
  );
  return { executor, ops };
}

function buildShopClients(dataSource: DataSource, shopFetch: typeof fetch) {
  const integrations = dataSource.getRepository(Integration);
  const noWait = () => Promise.resolve();
  return {
    cafe24Client: new Cafe24ApiClient(
      integrations,
      dataSource,
      shopFetch,
      noWait,
    ),
    makeshopClient: new MakeshopApiClient(
      integrations,
      dataSource,
      shopFetch,
      noWait,
    ),
  };
}
