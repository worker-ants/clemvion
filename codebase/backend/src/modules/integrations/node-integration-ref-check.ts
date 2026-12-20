import type { Logger } from '@nestjs/common';
import { throwInvalidReferences } from '../../common/utils/reference-in-scope';
import { PROCEDURE_BOOK_NOT_FOUND_MESSAGE } from '../sop/procedure-books/procedure-book-exceptions';
import { loadExistingProcedureBookIds } from '../sop/procedure-books/procedure-book-lookup';
import { INTEGRATION_NOT_FOUND_MESSAGE } from './integration-visibility';
import {
  type NodeIntegrationRef,
  type NodeIntegrationRefKind,
  type StoredNodeConfig,
  changedNodeIntegrationRefs,
  clearNodeIntegrationRefs,
} from './node-integration-refs';
import {
  type PersonalIntegrationUseFacts,
  isPersonalIntegration,
  judgePersonalIntegrationUse,
} from './personal-integration-use';
import {
  type SqlRunner,
  loadIntegrationRefRows,
  loadWorkspaceMemberIds,
  logPersonalIntegrationUseRejection,
} from './personal-integration-use-facts';

/*
 * 저장 · 복제 · 가져오기 · 버전 복원에서 노드 `config` 의 통합 참조를 판정한다(CLE-PLAT-DATA-INTREF 「통합 참조」, CLE-INT-MANAGE
 * 「개인 통합 사용 판정」). 통과하지 못한 참조를 돌려주고, 거절할지 비울지는 부르는 쪽이 경로에 따라 정한다.
 *
 * 통과하지 못하는 참조는 워크스페이스에 없는 통합(다른 워크스페이스 통합 포함), 문자열이 아닌 값, 판정을 통과하지 못한 개인 통합이다.
 * 셋을 구분해 돌려주지 않는다. 응답에서 없는 통합과 남의 개인 통합이 구분되면 안 된다. 표현식 참조는 판정하지 않는다.
 *
 * SOP 에이전트의 절차집 참조(`kind: 'procedureBook'`)도 같은 함수로 판정한다. 자원마다 다른 것(존재 조회, 접근 판정, 거절 문구)은
 * 자원별 해석기({@link NodeRefResolver})에 두고, 아래 검사 함수들은 어느 자원인지 구분하지 않는다. 참조하는 자원 유형이 늘면
 * 해석기를 하나 쓰고 {@link REF_RESOLVERS} 에 올린다.
 */

/** 경로 종류와 그 경로만 가진 사실. 복제 · 가져오기는 요청자가 작성자라서 따로 받지 않는다. */
export type IntegrationRefCheckPath =
  { path: 'save'; saverId: string } | { path: 'clone' } | { path: 'restore' };

export interface IntegrationRefCandidate {
  /** 로그에 남길 노드 id. 캔버스 저장의 새 노드는 요청이 보낸 id 이고 복제 · 가져오기는 새로 발급한 id 다. */
  nodeId: string | null;
  ref: NodeIntegrationRef;
}

function factsFor(
  check: IntegrationRefCheckPath,
  common: { integrationOwnerId: string; workflowAuthorId: string | null },
  memberIds: ReadonlySet<string>,
): PersonalIntegrationUseFacts {
  switch (check.path) {
    case 'save':
      return { ...common, path: 'save', saverId: check.saverId };
    case 'clone':
      return { ...common, path: 'clone' };
    case 'restore':
      return {
        ...common,
        path: 'restore',
        ownerIsMember: memberIds.has(common.integrationOwnerId),
      };
  }
}

/** 저장 검사 400 의 `details[].message`. 없는 통합의 404 본문과 같은 문구다(REQ-INTMGMT-052). */
export const INTEGRATION_REF_INVALID_MESSAGE = INTEGRATION_NOT_FOUND_MESSAGE;

/** 절차집 자리의 저장 검사 400 문구. 없는 절차집의 404 본문(`procedureBookNotFound`)과 같은 문구다. */
export const PROCEDURE_BOOK_REF_INVALID_MESSAGE =
  PROCEDURE_BOOK_NOT_FOUND_MESSAGE;

/** 검사 한 번에서 모든 참조가 함께 쓰는 사실. */
interface RefCheckContext {
  workspaceId: string;
  /** 노드가 속한(복제 · 가져오기는 새로 만드는) 워크플로우의 작성자. */
  workflowAuthorId: string | null;
  check: IntegrationRefCheckPath;
}

/** 대상 하나를 그 경로에서 쓸 수 있는지. `nodeId` 는 거절 로그에만 쓴다. */
type RefTargetJudge = (targetId: string, nodeId: string | null) => boolean;

/** 노드가 참조하는 자원 한 종류의 해석기. */
interface NodeRefResolver {
  /** 저장 검사 400 의 `details[].message`. 없는 대상과 쓸 수 없는 대상이 같은 문구를 받는다. */
  readonly invalidMessage: string;
  /**
   * `targetIds` 를 워크스페이스 안에서 한 번에 조회하고, 대상 하나를 판정하는 함수를 돌려준다. 조회에 없는 대상은 쓸 수 없다.
   * `targetIds` 가 비어 있거나 모두 UUID 모양이 아니면 쿼리를 보내지 않는다.
   */
  prepareJudge(
    runner: SqlRunner,
    logger: Pick<Logger, 'warn'>,
    context: RefCheckContext,
    targetIds: readonly string[],
  ): Promise<RefTargetJudge>;
}

/** 통합. 개인 통합은 개인 통합 사용 판정까지 통과해야 쓸 수 있고, 통과하지 못한 이유는 서버 로그에만 남긴다. */
const integrationRefResolver: NodeRefResolver = {
  invalidMessage: INTEGRATION_REF_INVALID_MESSAGE,
  async prepareJudge(runner, logger, context, targetIds) {
    const { workspaceId, workflowAuthorId, check } = context;
    const rows = await loadIntegrationRefRows(runner, workspaceId, targetIds);
    const personalOwners = [...rows.values()]
      .filter(isPersonalIntegration)
      .map((row) => row.createdBy);
    const memberIds =
      check.path === 'restore' && personalOwners.length > 0
        ? await loadWorkspaceMemberIds(runner, workspaceId, personalOwners)
        : new Set<string>();

    return (targetId, nodeId) => {
      const row = rows.get(targetId);
      if (!row) return false;
      if (!isPersonalIntegration(row)) return true;
      const reason = judgePersonalIntegrationUse(
        factsFor(
          check,
          { integrationOwnerId: row.createdBy, workflowAuthorId },
          memberIds,
        ),
      );
      if (reason === null) return true;
      logPersonalIntegrationUseRejection(logger, {
        path: check.path,
        workspaceId,
        nodeId,
        integrationId: row.id,
        reason,
      });
      return false;
    };
  },
};

/**
 * 절차집. 이 워크스페이스에 있는지만 보고 개인 통합 판정은 없다. 없는 절차집(지워진 절차집 포함)은 다른 워크스페이스의 절차집과
 * 같게 다룬다.
 */
const procedureBookRefResolver: NodeRefResolver = {
  invalidMessage: PROCEDURE_BOOK_REF_INVALID_MESSAGE,
  async prepareJudge(runner, _logger, { workspaceId }, targetIds) {
    const bookIds = await loadExistingProcedureBookIds(
      runner,
      workspaceId,
      targetIds,
    );
    return (targetId) => bookIds.has(targetId);
  },
};

/** 참조 자리가 가리키는 자원의 해석기. 자리가 늘면 여기에 올려야 컴파일된다. */
const REF_RESOLVERS: Readonly<Record<NodeIntegrationRefKind, NodeRefResolver>> =
  {
    integrationId: integrationRefResolver,
    mcpServer: integrationRefResolver,
    connection: integrationRefResolver,
    procedureBook: procedureBookRefResolver,
  };

function resolverOf(ref: NodeIntegrationRef): NodeRefResolver {
  return REF_RESOLVERS[ref.kind];
}

/**
 * `candidates` 가운데 그 경로에서 쓸 수 없는 참조를 순서대로 돌려준다. 자원이 섞여 있어도 순서는 `candidates` 의 순서다. 쿼리는
 * `runner` 로 보낸다. 저장 경로는 워크플로우 행을 잠근 트랜잭션의 EntityManager 를 넘긴다(CLE-WF-DATA 저장 3단계).
 */
export async function findUnusableIntegrationRefs<
  T extends IntegrationRefCandidate,
>(
  runner: SqlRunner,
  logger: Pick<Logger, 'warn'>,
  args: RefCheckContext & { candidates: readonly T[] },
): Promise<T[]> {
  const { candidates, ...context } = args;
  const judged = candidates.filter((c) => !c.ref.expression);
  if (judged.length === 0) return [];
  const judges = new Map<NodeRefResolver, RefTargetJudge>();
  for (const resolver of new Set(Object.values(REF_RESOLVERS))) {
    const targetIds = judged.flatMap(({ ref }) =>
      resolverOf(ref) === resolver && ref.targetId !== null
        ? [ref.targetId]
        : [],
    );
    judges.set(
      resolver,
      await resolver.prepareJudge(runner, logger, context, targetIds),
    );
  }
  return judged.filter(({ ref, nodeId }) => {
    const judge = judges.get(resolverOf(ref));
    return ref.targetId === null || !judge?.(ref.targetId, nodeId);
  });
}

/** 판정할 노드 하나. `stored` 는 같은 id 로 저장된 노드이고 없으면 새 노드다(모든 참조가 새 참조). */
export interface NodeRefInput {
  /** 로그 · 응답에 싣는 노드 id. 복제 · 가져오기는 새로 발급한 id 이고, 노드 생성은 저장 전이라 `null` 이다. */
  nodeId: string | null;
  type: string;
  config: unknown;
  stored?: StoredNodeConfig;
}

/** 복제 · 가져오기 · 버전 복원이 비운 참조(응답 `data.clearedIntegrationRefs` 의 원소). 비운 이유는 싣지 않는다. */
export interface ClearedIntegrationRef {
  /** 작업 뒤 노드의 id. */
  nodeId: string;
  nodeLabel: string;
  /** 노드 안의 경로. MCP 서버 항목의 `j` 는 비우기 전 순서다. */
  field: string;
}

/**
 * 노드 생성 · 수정과 캔버스 저장의 검사(REQ-INTMGMT-054). 새로 넣거나 바꾼 참조 가운데 쓸 수 없는 것을 모두 모아 400
 * `VALIDATION_ERROR`(`details[].code`=`INVALID_FIELD`)로 거절한다. `field` 는 `fieldPrefix` 에 노드 안의 경로를 붙인 값이다
 * (캔버스 저장은 `nodes[i].`, 노드 생성 · 수정은 빈 문자열).
 */
export async function assertNodeIntegrationRefsUsable(
  runner: SqlRunner,
  logger: Pick<Logger, 'warn'>,
  args: {
    workspaceId: string;
    workflowAuthorId: string | null;
    saverId: string;
    nodes: ReadonlyArray<NodeRefInput & { fieldPrefix: string }>;
  },
): Promise<void> {
  const candidates = args.nodes.flatMap((node) =>
    changedNodeIntegrationRefs(node.type, node.config, node.stored).map(
      (ref) => ({
        nodeId: node.nodeId,
        ref,
        field: `${node.fieldPrefix}${ref.field}`,
      }),
    ),
  );
  const unusable = await findUnusableIntegrationRefs(runner, logger, {
    workspaceId: args.workspaceId,
    workflowAuthorId: args.workflowAuthorId,
    check: { path: 'save', saverId: args.saverId },
    candidates,
  });
  if (unusable.length > 0) {
    throwInvalidReferences(
      unusable.map((c) => ({
        field: c.field,
        message: resolverOf(c.ref).invalidMessage,
      })),
    );
  }
}

/**
 * 복제 · 가져오기 · 버전 복원의 참조 비우기(REQ-WFLIST-054 · 055, REQ-WFVER-026). 쓸 수 없는 참조를 비운 `config` 를 입력과
 * 같은 순서로 돌려주고 비운 참조를 알린다. 버전 복원은 `stored` 에 지금 노드를 넘겨 지금 노드와 다른 참조만 본다.
 */
export async function clearUnusableNodeIntegrationRefs(
  runner: SqlRunner,
  logger: Pick<Logger, 'warn'>,
  args: {
    workspaceId: string;
    workflowAuthorId: string | null;
    check: { path: 'clone' } | { path: 'restore' };
    nodes: ReadonlyArray<
      NodeRefInput & {
        nodeId: string;
        nodeLabel: string;
        config: Record<string, unknown>;
      }
    >;
  },
): Promise<{
  configs: Record<string, unknown>[];
  cleared: ClearedIntegrationRef[];
}> {
  const candidates = args.nodes.flatMap((node, index) =>
    changedNodeIntegrationRefs(node.type, node.config, node.stored).map(
      (ref) => ({ nodeId: node.nodeId, ref, index }),
    ),
  );
  const unusable = await findUnusableIntegrationRefs(runner, logger, {
    workspaceId: args.workspaceId,
    workflowAuthorId: args.workflowAuthorId,
    check: args.check,
    candidates,
  });
  const fieldsByNode = new Map<number, Set<string>>();
  for (const c of unusable) {
    const fields = fieldsByNode.get(c.index) ?? new Set<string>();
    fields.add(c.ref.field);
    fieldsByNode.set(c.index, fields);
  }
  return {
    configs: args.nodes.map((node, index) =>
      clearNodeIntegrationRefs(
        node.config,
        fieldsByNode.get(index) ?? new Set<string>(),
      ),
    ),
    cleared: unusable.map((c) => ({
      nodeId: c.nodeId,
      nodeLabel: args.nodes[c.index].nodeLabel,
      field: c.ref.field,
    })),
  };
}
