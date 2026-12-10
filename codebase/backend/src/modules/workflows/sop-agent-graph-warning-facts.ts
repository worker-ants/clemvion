import { type EntityManager, In } from 'typeorm';
import { isUuidShaped } from '../../common/utils/uuid';
import { isPlainRecord } from '../../common/utils/plain-record';
import { Integration } from '../integrations/entities/integration.entity';
import { ProcedureBook } from '../sop/procedure-books/entities/procedure-book.entity';
import { ProcedureBookVersion } from '../sop/procedure-books/entities/procedure-book-version.entity';
import type { ProcedureBookTool } from '../sop/book/procedure-book-definition.schema';
import { Trigger } from '../triggers/entities/trigger.entity';
import {
  isWebChatInstance,
  readStoredIdentity,
  readWebChatIdentityMode,
} from '../triggers/webchat-identity-secret';
import { grantedScopesOf } from '../../nodes/integration/_ops/scope-status';
import type {
  SopAgentGraphWarningDeps,
  SopApprovedBookFacts,
  SopConnectionFacts,
  SopIdentityTriggerFacts,
} from '../../nodes/ai/sop-agent/sop-agent-graph-warnings';

interface ApprovedBookRow {
  bookId: string;
  services: string[] | null;
  tools: ProcedureBookTool[] | null;
}

/**
 * SOP 에이전트 노드 그래프 경고가 보는 사실을 워크스페이스 경계 안에서 읽는다. 저장 트랜잭션이 끝난 뒤 부르므로 `manager` 는
 * 트랜잭션 밖의 매니저다. 조회 하나가 실패해도 트랜잭션을 깨지 않는다.
 *
 * - 절차집: 절차집마다 가장 큰 번호의 승인 버전 한 행. 행이 없으면 지워졌거나 승인 버전이 없는 것이다. `services` 와
 *   컴파일 결과의 도구 목록만 읽고 임베딩은 읽지 않는다.
 * - 통합: 존재와 자격 증명 `scopes` 만 본다. 통합은 지우면 행이 사라진다.
 * - 트리거: 같은 워크플로우의 웹채팅 트리거 가운데 고객 식별 모드가 `off` 가 아닌 것.
 *
 * UUID 모양이 아닌 ID 는 조회하지 않는다. 없는 것으로 남아 경고가 뜬다.
 */
export function createSopAgentGraphWarningDeps(
  manager: EntityManager,
  scope: { workspaceId: string; workflowId: string },
): SopAgentGraphWarningDeps {
  return {
    loadApprovedBooks: async (bookIds) => {
      const map = new Map<string, SopApprovedBookFacts>();
      const ids = bookIds.filter(isUuidShaped);
      if (ids.length === 0) return map;
      const rows = await manager
        .createQueryBuilder(ProcedureBookVersion, 'v')
        .innerJoin(ProcedureBook, 'pb', 'pb.id = v.procedure_book_id')
        .select('v.procedure_book_id', 'bookId')
        .addSelect('v.services', 'services')
        .addSelect(`v.compiled -> 'tools'`, 'tools')
        .distinctOn(['v.procedure_book_id'])
        .where('v.procedure_book_id IN (:...ids)', { ids })
        .andWhere('pb.workspace_id = :workspaceId', {
          workspaceId: scope.workspaceId,
        })
        .orderBy('v.procedure_book_id')
        .addOrderBy('v.version', 'DESC')
        .getRawMany<ApprovedBookRow>();
      for (const row of rows) {
        map.set(row.bookId, {
          services: row.services ?? [],
          bindings: (row.tools ?? []).flatMap((tool) =>
            tool.binding ? [tool.binding] : [],
          ),
        });
      }
      return map;
    },

    loadConnections: async (integrationIds) => {
      const map = new Map<string, SopConnectionFacts>();
      const ids = integrationIds.filter(isUuidShaped);
      if (ids.length === 0) return map;
      const rows = await manager.getRepository(Integration).find({
        where: { id: In(ids), workspaceId: scope.workspaceId },
        select: { id: true, credentials: true },
      });
      for (const row of rows) {
        map.set(row.id, { grantedScopes: grantedScopesOf(row) });
      }
      return map;
    },

    loadIdentityTriggers: async () => {
      const rows = await manager.getRepository(Trigger).find({
        where: {
          workflowId: scope.workflowId,
          workspaceId: scope.workspaceId,
          type: 'webhook',
        },
        select: { id: true, type: true, config: true },
      });
      return rows
        .filter(
          (row) =>
            isWebChatInstance(row) &&
            readWebChatIdentityMode(row.config) !== 'off',
        )
        .map((row): SopIdentityTriggerFacts => {
          const source = readStoredIdentity(row.config).memberSource;
          const integrationId = isPlainRecord(source)
            ? source.integrationId
            : undefined;
          return {
            memberSourceIntegrationId:
              typeof integrationId === 'string' && integrationId !== ''
                ? integrationId
                : null,
          };
        });
    },
  };
}
