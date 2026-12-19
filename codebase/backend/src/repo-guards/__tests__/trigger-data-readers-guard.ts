// 실행 컨텍스트 `triggerData` 를 읽는 지점 허용 목록 가드 — 스캔 · 판정 순수 로직.
//
// 소비처는 형제 파일 `trigger-data-readers.spec.ts`. 배경 · 근거는 그 파일 헤더에 있다.

import * as fs from 'node:fs';
import * as ts from 'typescript';
import {
  collectTsFiles,
  enclosingScopeName,
  toPosixRelative,
} from '../../common/__test-utils__/source-scan';

/** 지키는 필드 이름. */
export const TRIGGER_DATA_FIELD = 'triggerData';

/**
 * 읽는 모양.
 * - `property`: `x.triggerData` · `x?.triggerData`
 * - `element`: `x['triggerData']`
 * - `destructure`: `const { triggerData } = x` · 매개변수 구조 분해 · 구조 분해 대입
 * - `in`: `'triggerData' in x`
 * - `argument`: 호출 인자로 넘긴 이름(`Reflect.get(x, 'triggerData')` 등)
 */
export type TriggerDataReadForm =
  'property' | 'element' | 'destructure' | 'in' | 'argument';

/**
 * `triggerData` 를 읽는 지점(`<저장소 루트 상대 경로>::<감싸는 함수>::<읽는 모양>`)과 그 이유.
 *
 * 노드가 보는 트리거 데이터는 `triggerDataOf`(`modules/execution-engine/utils/sub-workflow-identity.ts`) 한 곳에서만
 * 꺼낸다. 서브 워크플로우 깊이(1 이상)에서 부모 실행의 `identity` 를 빼는 곳이 거기다. 새 지점이 걸리면 `triggerDataOf`
 * 를 거치게 고친다. `createContext` 처럼 옵션에서 꺼내 넣기만 하고 `ExecutionContext` 를 읽지 않는 지점만 이유를 적어
 * 올린다.
 */
export const TRIGGER_DATA_READERS: Readonly<Record<string, string>> = {
  'codebase/backend/src/modules/execution-engine/utils/sub-workflow-identity.ts::triggerDataOf::property':
    '관문. 서브 워크플로우 깊이(1 이상)에서는 identity 를 뺀 사본을 돌려준다',
  'codebase/backend/src/modules/execution-engine/context/execution-context.service.ts::createContext::destructure':
    'createContext 옵션에서 꺼내 새 context 에 넣는다. ExecutionContext 를 읽지 않는다',
};

/** 필드 이름을 값으로 적은 문자열(`'triggerData'` · 치환 없는 템플릿)인가. */
function isFieldLiteral(node: ts.Node | undefined): boolean {
  return (
    node !== undefined &&
    ts.isStringLiteralLike(node) &&
    node.text === TRIGGER_DATA_FIELD
  );
}

/** 속성 이름 자리에 적은 필드 이름(`triggerData` · `'triggerData'`)인가. 값 자리의 식별자에는 쓰지 않는다. */
function isFieldName(node: ts.Node | undefined): boolean {
  return (
    isFieldLiteral(node) ||
    (node !== undefined &&
      ts.isIdentifier(node) &&
      node.text === TRIGGER_DATA_FIELD)
  );
}

/** 괄호 · 단언을 벗긴 바깥 노드. `(x.triggerData as T) = v` 같은 대입 대상을 가린다. */
function outerExpression(node: ts.Node): ts.Node {
  let cur = node;
  while (
    cur.parent &&
    (ts.isParenthesizedExpression(cur.parent) ||
      ts.isAsExpression(cur.parent) ||
      ts.isNonNullExpression(cur.parent) ||
      ts.isSatisfiesExpression(cur.parent) ||
      ts.isTypeAssertionExpression(cur.parent))
  ) {
    cur = cur.parent;
  }
  return cur;
}

/** 값을 읽지 않는 자리인가. 단순 대입(`=`)의 왼쪽과 `delete` 의 대상이다. `??=` 같은 복합 대입은 읽는다. */
function isWriteOnly(access: ts.Node): boolean {
  const outer = outerExpression(access);
  const parent = outer.parent;
  if (!parent) return false;
  if (ts.isDeleteExpression(parent)) return true;
  return (
    ts.isBinaryExpression(parent) &&
    parent.left === outer &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
}

/**
 * 구조 분해 대입(`({ triggerData } = x)`)의 왼쪽 객체 리터럴인가. 객체 · 배열 패턴 안에 중첩된 것도 따라 올라간다.
 * `for (… of …)` 머리의 대입 패턴은 보지 않는다. `const` 로 선언한 구조 분해는 바인딩이라 위에서 따로 잡는다.
 */
function isAssignmentPattern(literal: ts.ObjectLiteralExpression): boolean {
  let cur: ts.Node = outerExpression(literal);
  for (;;) {
    const parent = cur.parent;
    if (!parent) return false;
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      return parent.left === cur;
    }
    if (
      ts.isPropertyAssignment(parent) &&
      parent.initializer === cur &&
      ts.isObjectLiteralExpression(parent.parent)
    ) {
      cur = outerExpression(parent.parent);
      continue;
    }
    if (ts.isArrayLiteralExpression(parent)) {
      cur = outerExpression(parent);
      continue;
    }
    return false;
  }
}

/** `x.triggerData` · `x?.triggerData`. */
function isPropertyRead(node: ts.Node): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    isFieldName(node.name) &&
    !isWriteOnly(node)
  );
}

/** `x['triggerData']`. */
function isElementRead(node: ts.Node): boolean {
  return (
    ts.isElementAccessExpression(node) &&
    isFieldLiteral(node.argumentExpression) &&
    !isWriteOnly(node)
  );
}

/** 선언 · 매개변수의 구조 분해(`const { triggerData } = x`). 나머지 요소(`...triggerData`)는 이름만 같은 새 변수다. */
function isBindingRead(node: ts.Node): boolean {
  return (
    ts.isBindingElement(node) &&
    ts.isObjectBindingPattern(node.parent) &&
    node.dotDotDotToken === undefined &&
    isFieldName(node.propertyName ?? node.name)
  );
}

/** 구조 분해 대입(`({ triggerData } = x)`). */
function isAssignmentPatternRead(node: ts.Node): boolean {
  return (
    (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
    isFieldName(node.name) &&
    ts.isObjectLiteralExpression(node.parent) &&
    isAssignmentPattern(node.parent)
  );
}

/** `'triggerData' in x`. */
function isInCheck(node: ts.Node): boolean {
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
    isFieldLiteral(node.left)
  );
}

/** 호출 · 생성 인자로 넘긴 이름(`Reflect.get(x, 'triggerData')`). */
function isNameArgument(node: ts.Node): boolean {
  return (
    (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
    (node.arguments ?? []).some(isFieldLiteral)
  );
}

/** 모양별 판정. 노드 하나는 많아야 한 모양이라 순서는 결과에 영향이 없다. */
const READ_FORMS: ReadonlyArray<
  readonly [TriggerDataReadForm, (node: ts.Node) => boolean]
> = [
  ['property', isPropertyRead],
  ['element', isElementRead],
  ['destructure', isBindingRead],
  ['destructure', isAssignmentPatternRead],
  ['in', isInCheck],
  ['argument', isNameArgument],
];

function readFormOf(node: ts.Node): TriggerDataReadForm | null {
  return READ_FORMS.find(([, matches]) => matches(node))?.[0] ?? null;
}

/**
 * 소스 하나에서 `triggerData` 를 읽는 지점(`<감싸는 함수>::<읽는 모양>`, 중복 없이 정렬)을 모은다.
 *
 * 받는 쪽의 형을 보지 않고 이름으로 잡는다. 다른 형의 같은 이름 속성도 걸리지만 놓치지는 않는다. 형 위치의 이름
 * (`Pick<ExecutionContext, 'triggerData'>` · `ExecutionContext['triggerData']`)과 주석은 읽기가 아니다. 단순 대입의
 * 왼쪽 · `delete` 대상 · 객체 리터럴의 속성(`{ triggerData: v }`)은 넣는 자리라 잡지 않는다.
 *
 * 이름을 거치지 않고 읽는 길(`{ ...context }` 를 펼친 뒤 키를 돌며 읽기, 이름을 변수에 담은 동적 접근)은 잡지 못한다.
 * 펼친 사본에서 `.triggerData` 로 읽으면 그 자리에서 걸린다.
 */
export function findTriggerDataReads(source: string): string[] {
  if (!source.includes(TRIGGER_DATA_FIELD)) return [];
  const sf = ts.createSourceFile(
    'probe.ts',
    source,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
  );
  const reads = new Set<string>();
  const visit = (node: ts.Node): void => {
    const form = readFormOf(node);
    if (form !== null) reads.add(`${enclosingScopeName(node, sf)}::${form}`);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return [...reads].sort();
}

/** `srcDir` 아래 운영 코드(`.spec.ts` 제외)에서 `triggerData` 를 읽는 지점(`<경로>::<함수>::<모양>`, 정렬). */
export function listTriggerDataReaders(
  repoRoot: string,
  srcDir: string,
): string[] {
  return collectTsFiles(srcDir)
    .flatMap((file) =>
      findTriggerDataReads(fs.readFileSync(file, 'utf8')).map(
        (read) => `${toPosixRelative(repoRoot, file)}::${read}`,
      ),
    )
    .sort();
}

/** 찾은 지점과 허용 목록의 차이. `added` 는 목록에 없는 새 읽기, `missing` 은 목록에 있는데 코드에 없는 지점이다. */
export function diffTriggerDataReaders(
  found: readonly string[],
  allowed: readonly string[],
): { added: string[]; missing: string[] } {
  return {
    added: found.filter((reader) => !allowed.includes(reader)),
    missing: allowed.filter((reader) => !found.includes(reader)),
  };
}
