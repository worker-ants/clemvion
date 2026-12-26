import { guideEmbeddingText } from './procedure-book-approval-inputs';
import { PROCEDURE_BOOK_RESERVED_IDS } from './procedure-book-compile';
import {
  type DefinitionCheckContext,
  SOP_PRINCIPAL_ROLES,
  classTarget,
  cycleLabel,
  edgeTarget,
  findPointerCycles,
  firstOrder,
  guideTarget,
  instanceTarget,
  procedureTarget,
  relationTarget,
  toolTarget,
} from './procedure-book-check-context';
import type { CheckTarget } from './procedure-book-check-issues';
import {
  type ProcedureBookTool,
  searchesKnowledgeBase,
} from './procedure-book-definition.schema';

/**
 * 절차 밖 항목의 정의 검사: ID, 개념 체계, 도구 계약, 안내 문서.
 * 근거: NERV `CLE-SOP-BOOK-CHECK` 「정의 검사」. 원형은 agent-demo `packages/core/src/snapshot/builder.ts` `check()` 다.
 */

/** 절차 ID 의 최대 길이. 채팅 채널 콜백 데이터 한도에서 나온다(`CLE-SOP-BOOK-CHECK` Rationale). */
export const PROCEDURE_ID_MAX_LENGTH = 32;
/** 안내 문서 임베딩 글(제목 · 빈 줄 · 본문)의 최대 길이. 코드 포인트로 센다(`CLE-SOP-BOOK` 「임베딩 저장」). */
export const GUIDE_EMBEDDING_MAX_CHARS = 3000;
/** 이보다 긴 안내 문서 본문은 경고한다. 코드 포인트로 센다. */
export const GUIDE_BODY_WARN_CHARS = 2000;

/**
 * LLM 입력에서 데이터를 감싸는 경계 태그 이름. 안내 문서에 이 이름의 태그가 있으면 경고한다.
 * clemvion 스펙에는 태그 이름 목록이 없다. agent-demo 의 목록에 clemvion 필드 이름 `guides` 를 더했다.
 * 프롬프트를 짜는 runner Task 가 실제로 쓰는 태그를 이 목록에 맞춘다.
 */
export const LLM_DATA_BOUNDARY_TAGS: readonly string[] = [
  'guides',
  'knowledge',
  'history',
  'collected',
  'state',
  'focus',
  'candidates',
  'utterance',
  'fields',
  'question',
  'task',
];

const BOUNDARY_TAG_PATTERN = new RegExp(
  `</?(?:${LLM_DATA_BOUNDARY_TAGS.join('|')})\\b`,
  'i',
);
const PROCEDURE_ID_PATTERN = /^[\x20-\x7E]+$/;
const RESERVED_IDS: ReadonlySet<string> = new Set(PROCEDURE_BOOK_RESERVED_IDS);
const ROLES: ReadonlySet<string> = new Set(SOP_PRINCIPAL_ROLES);

/** 코드 포인트 수 */
function codePointLength(text: string): number {
  return [...text].length;
}

function checkDuplicates(
  ctx: DefinitionCheckContext,
  targets: readonly CheckTarget[],
  path: string,
): void {
  const first = new Map<string, CheckTarget>();
  for (const at of targets) {
    const earlier = first.get(at.target);
    if (earlier === undefined) {
      first.set(at.target, at);
      continue;
    }
    ctx.issues.error(
      'duplicate-id',
      at,
      { id: at.target, firstKind: earlier.kind },
      path,
    );
  }
}

/** ID 공간마다 겹침 · 예약어, 절차 ID 형식 */
export function checkIdentifiers(ctx: DefinitionCheckContext): void {
  const { ontology, procedures, tools, guides } = ctx.definition;
  // 클래스 · 인스턴스 · 절차는 간선이 함께 가리키므로 하나의 ID 공간이다(`CLE-SOP-BOOK-SCHEMA` 「공통 규칙」).
  const shared = [
    ...ontology.classes.map((item, index) => classTarget(index, item.id)),
    ...ontology.instances.map((item, index) => instanceTarget(index, item.id)),
    ...procedures.map((item, index) => procedureTarget(index, item.id)),
  ];
  checkDuplicates(ctx, shared, 'id');
  for (const at of shared) {
    if (RESERVED_IDS.has(at.target)) {
      ctx.issues.error(
        'reserved-id',
        at,
        { id: at.target, reserved: PROCEDURE_BOOK_RESERVED_IDS.join(', ') },
        'id',
      );
    }
  }
  checkDuplicates(
    ctx,
    ontology.relations.map((item, index) => relationTarget(index, item.name)),
    'name',
  );
  checkDuplicates(
    ctx,
    tools.map((item, index) => toolTarget(index, item.id)),
    'id',
  );
  checkDuplicates(
    ctx,
    guides.map((item, index) => guideTarget(index, item.id)),
    'id',
  );

  procedures.forEach((procedure, index) => {
    const length = codePointLength(procedure.id);
    if (
      length > PROCEDURE_ID_MAX_LENGTH ||
      !PROCEDURE_ID_PATTERN.test(procedure.id)
    ) {
      ctx.issues.error(
        'bad-procedure-id',
        procedureTarget(index, procedure.id),
        { max: PROCEDURE_ID_MAX_LENGTH, length },
        'id',
      );
    }
  });
}

type OntologyClass =
  DefinitionCheckContext['definition']['ontology']['classes'][number];

/** 클래스의 확인 계약(`verifyTool`) */
function checkVerifyTool(
  ctx: DefinitionCheckContext,
  item: OntologyClass,
  at: CheckTarget,
): void {
  if (item.verifyTool === undefined) return;
  const tool = ctx.toolById.get(item.verifyTool);
  if (tool === undefined) {
    ctx.issues.error(
      'dangling-tool:verify',
      at,
      { tool: item.verifyTool },
      'verifyTool',
    );
    return;
  }
  if (tool.type !== 'read') {
    ctx.issues.error(
      'verify-not-read',
      at,
      { tool: tool.id, type: tool.type },
      'verifyTool',
    );
  }
  if (tool.returns === 'guides') {
    ctx.issues.error(
      'search-tool-misplaced:verify',
      at,
      { tool: tool.id },
      'verifyTool',
    );
  }
}

/** 클래스: 상위 · 식별자 · 소유자 · 확인 계약 · 상위 순환 */
function checkClasses(ctx: DefinitionCheckContext): void {
  const { ontology } = ctx.definition;
  const identifierOwner = new Map<string, string>();

  ontology.classes.forEach((item, index) => {
    const at = classTarget(index, item.id);
    if (item.parent !== undefined && !ctx.classById.has(item.parent)) {
      ctx.issues.error(
        'dangling-parent',
        at,
        { parent: item.parent },
        'parent',
      );
    }
    if (item.identifier !== undefined) {
      const owner = identifierOwner.get(item.identifier);
      if (owner === undefined) {
        identifierOwner.set(item.identifier, item.id);
      } else {
        ctx.issues.error(
          'identifier-ambiguous',
          at,
          { identifier: item.identifier, owner },
          'identifier',
        );
      }
    }
    const hasProperties = item.properties.length > 0;
    if (
      item.identifier !== undefined &&
      hasProperties &&
      !item.properties.includes(item.identifier)
    ) {
      ctx.issues.error(
        'bad-identifier',
        at,
        { identifier: item.identifier },
        'identifier',
      );
    }
    if (
      item.owner !== undefined &&
      hasProperties &&
      !item.properties.includes(item.owner)
    ) {
      ctx.issues.error('bad-owner', at, { owner: item.owner }, 'owner');
    }
    checkVerifyTool(ctx, item, at);
  });

  const classOrder = firstOrder(ontology.classes.map((item) => item.id));
  for (const cycle of findPointerCycles(
    ontology.classes.map((item) => item.id),
    (id) => ctx.classById.get(id)?.parent,
    classOrder,
  )) {
    ctx.issues.error(
      'parent-cycle',
      classTarget(classOrder.get(cycle[0]) ?? 0, cycleLabel(cycle)),
      {},
    );
  }
}

/** 인스턴스: 클래스 · 안내 문서 */
function checkInstances(ctx: DefinitionCheckContext): void {
  const { ontology } = ctx.definition;
  ontology.instances.forEach((item, index) => {
    const at = instanceTarget(index, item.id);
    if (!ctx.classById.has(item.classId)) {
      ctx.issues.error(
        'dangling-class',
        at,
        { classId: item.classId },
        'classId',
      );
    }
    for (const guideId of item.guides) {
      if (!ctx.guideById.has(guideId)) {
        ctx.issues.error(
          'dangling-guide:instance',
          at,
          { guide: guideId },
          'guides',
        );
      }
    }
  });
}

/** 간선: 관계 · 양 끝 ID */
function checkEdges(ctx: DefinitionCheckContext): void {
  const { ontology } = ctx.definition;
  const known = (id: string): boolean =>
    ctx.classById.has(id) ||
    ctx.instanceById.has(id) ||
    ctx.procedureById.has(id);
  ontology.edges.forEach((edge, index) => {
    const at = edgeTarget(index, edge);
    if (!ctx.relationByName.has(edge.name)) {
      ctx.issues.error(
        'dangling-relation',
        at,
        { relation: edge.name },
        'name',
      );
    }
    if (!known(edge.from)) {
      ctx.issues.error('dangling-edge:from', at, { id: edge.from }, 'from');
    }
    if (!known(edge.to)) {
      ctx.issues.error('dangling-edge:to', at, { id: edge.to }, 'to');
    }
  });
}

/** 클래스 · 인스턴스 · 간선 */
export function checkOntology(ctx: DefinitionCheckContext): void {
  checkClasses(ctx);
  checkInstances(ctx);
  checkEdges(ctx);
}

function unknownRoles(roles: readonly string[]): string[] {
  return roles.filter((role) => !ROLES.has(role));
}

/** `unknown-role` 문장에 끼울 값 */
function unknownRoleParams(unknown: readonly string[]): {
  unknown: string;
  roles: string;
} {
  return {
    unknown: unknown.join(', '),
    roles: SOP_PRINCIPAL_ROLES.join(', '),
  };
}

/**
 * 지식 저장소에서 찾는 계약의 접근 권한. 저장소 문서는 역할로 거르지 않으므로 적은 제한은 지켜지지 않는다. 고칠 곳이 하나라
 * 계약마다 하나만 낸다.
 */
function checkSearchSourceAccess(
  ctx: DefinitionCheckContext,
  tool: ProcedureBookTool,
  at: CheckTarget,
): void {
  if (tool.access !== 'public') {
    ctx.issues.error('search-source-restricted', at, {}, 'access');
  } else if (tool.requiredRoles.length > 0) {
    ctx.issues.error('search-source-restricted', at, {}, 'requiredRoles');
  }
}

/** 도구 계약 */
export function checkTools(ctx: DefinitionCheckContext): void {
  ctx.definition.tools.forEach((tool, index) => {
    const at = toolTarget(index, tool.id);
    if (tool.returns === 'data' && tool.source !== undefined) {
      ctx.issues.error('search-source-misplaced', at, {}, 'source');
    }
    const inKnowledgeBase = searchesKnowledgeBase(tool);
    if (inKnowledgeBase) checkSearchSourceAccess(ctx, tool, at);
    if (tool.access === 'owner') {
      if (tool.owner === undefined) {
        if (!inKnowledgeBase) {
          ctx.issues.error('missing-owner', at, {}, 'owner');
        }
      } else {
        const ownerClass = ctx.classById.get(tool.owner.class);
        if (ownerClass === undefined) {
          ctx.issues.error(
            'dangling-owner-class',
            at,
            { classId: tool.owner.class },
            'owner.class',
          );
        } else if (
          ownerClass.properties.length > 0 &&
          !ownerClass.properties.includes(tool.owner.via)
        ) {
          ctx.issues.error(
            'bad-owner-via',
            at,
            { classId: ownerClass.id, via: tool.owner.via },
            'owner.via',
          );
        }
      }
    }
    if (
      tool.access === 'role' &&
      tool.requiredRoles.length === 0 &&
      !inKnowledgeBase
    ) {
      ctx.issues.error('missing-roles', at, {}, 'requiredRoles');
    }
    if (Object.hasOwn(tool.output, 'rows')) {
      ctx.issues.error('reserved-output-name', at, {}, 'output.rows');
    }
    if (
      tool.returns === 'data' &&
      tool.rows === undefined &&
      Object.keys(tool.output).length === 0
    ) {
      ctx.issues.warning('output-unspecified', at, {}, 'output');
    }
    const unknown = unknownRoles(tool.requiredRoles);
    if (unknown.length > 0) {
      ctx.issues.warning(
        'unknown-role',
        at,
        unknownRoleParams(unknown),
        'requiredRoles',
      );
    }
  });
}

/** 안내 문서 */
export function checkGuides(ctx: DefinitionCheckContext): void {
  ctx.definition.guides.forEach((guide, index) => {
    const at = guideTarget(index, guide.id);
    const embeddingLength = codePointLength(guideEmbeddingText(guide));
    if (embeddingLength > GUIDE_EMBEDDING_MAX_CHARS) {
      ctx.issues.error('guide-embedding-too-long', at, {
        max: GUIDE_EMBEDDING_MAX_CHARS,
        length: embeddingLength,
      });
    }
    const bodyLength = codePointLength(guide.body);
    if (bodyLength > GUIDE_BODY_WARN_CHARS) {
      ctx.issues.warning(
        'guide-long',
        at,
        { max: GUIDE_BODY_WARN_CHARS, length: bodyLength },
        'body',
      );
    }
    const inTitle = BOUNDARY_TAG_PATTERN.test(guide.title);
    const inBody = BOUNDARY_TAG_PATTERN.test(guide.body);
    if (inTitle || inBody) {
      ctx.issues.warning(
        'guide-boundary-tag',
        at,
        {},
        inTitle && inBody ? undefined : inTitle ? 'title' : 'body',
      );
    }
    const unknown = unknownRoles(guide.acl.roles);
    if (unknown.length > 0) {
      ctx.issues.warning(
        'unknown-role',
        at,
        unknownRoleParams(unknown),
        'acl.roles',
      );
    }
  });
}
