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

const KIND_LABEL: Readonly<Record<CheckTarget['kind'], string>> = {
  class: '클래스',
  instance: '인스턴스',
  relation: '관계',
  edge: '간선',
  procedure: '절차',
  tool: '계약',
  guide: '안내 문서',
};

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
      `ID 가 겹칩니다 ('${at.target}', 먼저 쓴 곳: ${KIND_LABEL[earlier.kind]})`,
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
        `'${at.target}' 는 예약어라 ID 로 쓸 수 없습니다 (예약어: ${PROCEDURE_BOOK_RESERVED_IDS.join(', ')})`,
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
        `절차 ID 는 ${PROCEDURE_ID_MAX_LENGTH}자 이하이고 ASCII 인쇄 가능 문자(U+0020~U+007E)만 쓸 수 있습니다 (${length}자)`,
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
      'dangling-tool',
      at,
      `확인 계약을 찾을 수 없습니다 (verifyTool: '${item.verifyTool}')`,
      'verifyTool',
    );
    return;
  }
  if (tool.type !== 'read') {
    ctx.issues.error(
      'verify-not-read',
      at,
      `확인 계약은 읽기(read) 계약이어야 합니다 ('${tool.id}': '${tool.type}')`,
      'verifyTool',
    );
  }
  if (tool.returns === 'guides') {
    ctx.issues.error(
      'search-tool-misplaced',
      at,
      `안내 문서 검색 계약은 확인 계약으로 쓸 수 없습니다. 검색은 절차의 guides.search 로만 합니다 ('${tool.id}')`,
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
        `상위 클래스를 찾을 수 없습니다 (parent: '${item.parent}')`,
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
          `식별자 이름 '${item.identifier}' 를 클래스 '${owner}' 도 씁니다. 요청 건 잠금 키의 종류가 정해지지 않습니다`,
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
        `식별자가 속성 목록에 없습니다 (identifier: '${item.identifier}')`,
        'identifier',
      );
    }
    if (
      item.owner !== undefined &&
      hasProperties &&
      !item.properties.includes(item.owner)
    ) {
      ctx.issues.error(
        'bad-owner',
        at,
        `소유자 속성이 속성 목록에 없습니다 (owner: '${item.owner}')`,
        'owner',
      );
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
      `상위 클래스(parent) 관계가 순환합니다`,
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
        `클래스를 찾을 수 없습니다 (classId: '${item.classId}')`,
        'classId',
      );
    }
    for (const guideId of item.guides) {
      if (!ctx.guideById.has(guideId)) {
        ctx.issues.error(
          'dangling-guide',
          at,
          `안내 문서를 찾을 수 없습니다 (guides: '${guideId}')`,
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
        `선언하지 않은 관계입니다 ('${edge.name}')`,
        'name',
      );
    }
    if (!known(edge.from)) {
      ctx.issues.error(
        'dangling-edge',
        at,
        `간선의 출발 ID 가 클래스 · 인스턴스 · 절차에 없습니다 (from: '${edge.from}')`,
        'from',
      );
    }
    if (!known(edge.to)) {
      ctx.issues.error(
        'dangling-edge',
        at,
        `간선의 도착 ID 가 클래스 · 인스턴스 · 절차에 없습니다 (to: '${edge.to}')`,
        'to',
      );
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

/** 도구 계약 */
export function checkTools(ctx: DefinitionCheckContext): void {
  ctx.definition.tools.forEach((tool, index) => {
    const at = toolTarget(index, tool.id);
    if (tool.access === 'owner') {
      if (tool.owner === undefined) {
        ctx.issues.error(
          'missing-owner',
          at,
          `접근 권한이 소유자(owner)인데 소유자 확인 규칙(owner)이 없습니다`,
          'owner',
        );
      } else {
        const ownerClass = ctx.classById.get(tool.owner.class);
        if (ownerClass === undefined) {
          ctx.issues.error(
            'dangling-owner-class',
            at,
            `소유자 확인 클래스를 찾을 수 없습니다 (owner.class: '${tool.owner.class}')`,
            'owner.class',
          );
        } else if (
          ownerClass.properties.length > 0 &&
          !ownerClass.properties.includes(tool.owner.via)
        ) {
          ctx.issues.error(
            'bad-owner-via',
            at,
            `소유자 확인 속성이 클래스 '${ownerClass.id}' 에 없습니다 (owner.via: '${tool.owner.via}')`,
            'owner.via',
          );
        }
      }
    }
    if (tool.access === 'role' && tool.requiredRoles.length === 0) {
      ctx.issues.error(
        'missing-roles',
        at,
        `접근 권한이 역할(role)인데 필요한 역할(requiredRoles)이 비었습니다`,
        'requiredRoles',
      );
    }
    if (Object.hasOwn(tool.output, 'rows')) {
      ctx.issues.error(
        'reserved-output-name',
        at,
        `출력 필드 이름으로 'rows' 를 쓸 수 없습니다. 목록 계약의 행이 실행 결과의 output.rows 에 실립니다`,
        'output.rows',
      );
    }
    if (
      tool.returns === 'data' &&
      tool.rows === undefined &&
      Object.keys(tool.output).length === 0
    ) {
      ctx.issues.warning(
        'output-unspecified',
        at,
        `출력 규격(output · rows)이 없어 실행 결과를 검사하지 않습니다. 돌려주는 필드를 적으세요`,
        'output',
      );
    }
    const unknown = unknownRoles(tool.requiredRoles);
    if (unknown.length > 0) {
      ctx.issues.warning(
        'unknown-role',
        at,
        `역할 표에 없는 이름입니다 (${unknown.join(', ')}). 어떤 고객과도 맞지 않습니다 (역할: ${SOP_PRINCIPAL_ROLES.join(', ')})`,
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
      ctx.issues.error(
        'guide-embedding-too-long',
        at,
        `제목 · 빈 줄 · 본문을 이은 글이 ${GUIDE_EMBEDDING_MAX_CHARS}자를 넘습니다 (${embeddingLength}자). 승인 때 문서 하나를 벡터 하나로 임베딩하고 글을 자르지 않습니다. 문서를 나누세요`,
      );
    }
    const bodyLength = codePointLength(guide.body);
    if (bodyLength > GUIDE_BODY_WARN_CHARS) {
      ctx.issues.warning(
        'guide-long',
        at,
        `본문이 ${GUIDE_BODY_WARN_CHARS}자를 넘습니다 (${bodyLength}자). 문서 하나가 검색 한 단위라 길면 검색이 흐려집니다. 나누세요`,
        'body',
      );
    }
    const inTitle = BOUNDARY_TAG_PATTERN.test(guide.title);
    const inBody = BOUNDARY_TAG_PATTERN.test(guide.body);
    if (inTitle || inBody) {
      ctx.issues.warning(
        'guide-boundary-tag',
        at,
        `데이터 경계 태그 이름이 있습니다. 전달할 때 표시용 문자로 바뀝니다. 지시문을 담은 문서인지 확인하세요`,
        inTitle && inBody ? undefined : inTitle ? 'title' : 'body',
      );
    }
    const unknown = unknownRoles(guide.acl.roles);
    if (unknown.length > 0) {
      ctx.issues.warning(
        'unknown-role',
        at,
        `역할 표에 없는 이름입니다 (${unknown.join(', ')}). 어떤 고객과도 맞지 않습니다 (역할: ${SOP_PRINCIPAL_ROLES.join(', ')})`,
        'acl.roles',
      );
    }
  });
}
