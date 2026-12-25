import {
  type Document,
  type DocumentOptions,
  isAlias,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  LineCounter,
  type Pair,
  parseDocument,
  type ParseOptions,
  type SchemaOptions,
  stringify,
  visit,
  type YAMLError,
  type YAMLMap,
} from 'yaml';
import {
  AGENT_DEMO_ONLY_TOP_KEYS,
  CLEMVION_ONLY_TOP_KEYS,
  convertAgentDemoBundle,
} from './agent-demo-format';
import {
  checkDefinitionStructure,
  normalizeProcedureBookDefinition,
} from './procedure-book-definition';
import type { ProcedureBookDefinition } from './procedure-book-definition.schema';
import {
  definitionErrorText,
  type DefinitionErrorText,
} from './procedure-book-definition-messages';
import {
  type DefinitionIssue,
  type DefinitionPath,
  pathFields,
  PROCEDURE_BOOK_DEFINITION_INVALID,
  type ProcedureBookDefinitionErrorItem,
  type ProcedureBookDefinitionErrorList,
  toErrorList,
} from './procedure-book-errors';
import { LimitedErrors } from './procedure-book-error-limits';

/**
 * 절차집 정의의 YAML 가져오기 · 내보내기. 근거: NERV `CLE-SOP-BOOK-SCHEMA` 「가져오기와 내보내기」,
 * `CLE-SOP-BOOK` REQ-SOPBOOK-007 ~ 009.
 */

/** 가져올 파일 하나. 가져오기 요청 본문의 `files[]` 항목이다. */
export interface ProcedureBookYamlFile {
  name: string;
  content: string;
}

export type ProcedureBookSourceFormat = 'clemvion' | 'agent-demo';

export type ProcedureBookImportResult =
  | {
      ok: true;
      /** 정규형 정의. 초안 전체를 이 값으로 바꾼다. */
      definition: ProcedureBookDefinition;
      format: ProcedureBookSourceFormat;
    }
  | ({ ok: false } & ProcedureBookDefinitionErrorList);

/** 내보낼 정의가 정규형이 되지 않을 때 던진다. 저장된 초안 · 승인 버전이면 생기지 않아야 한다. */
export class ProcedureBookDefinitionInvalidError extends Error {
  readonly code = PROCEDURE_BOOK_DEFINITION_INVALID;

  constructor(readonly errors: ProcedureBookDefinitionErrorItem[]) {
    super(
      `procedure book definition is invalid: ${errors
        .slice(0, 3)
        .map((error) => `${error.path || '(root)'} ${error.message}`)
        .join('; ')}`,
    );
    this.name = 'ProcedureBookDefinitionInvalidError';
  }
}

/** 파일 하나에 둘 수 있는 별칭 수. 정의 형식 「가져오기」: 별칭 수가 100을 넘으면 구조 에러다. */
const MAX_ALIAS_COUNT = 100;

/** YAML 1.2 core 스키마의 태그. 이 밖의 태그는 사용자 정의 태그로 보고 받지 않는다. */
const CORE_SCHEMA_TAGS = new Set([
  'tag:yaml.org,2002:map',
  'tag:yaml.org,2002:seq',
  'tag:yaml.org,2002:str',
  'tag:yaml.org,2002:int',
  'tag:yaml.org,2002:float',
  'tag:yaml.org,2002:bool',
  'tag:yaml.org,2002:null',
]);

/**
 * 가져오기의 YAML 읽기 옵션. 한 맵 안의 같은 키(`uniqueKeys`)는 `parseProcedureBookYamlDocument` 가 따로 본다.
 * yaml 의 판정은 키마다 앞 키를 모두 훑어서 키 7만 개짜리 맵 하나(약 1MB)에 20초 넘게 걸린다.
 *
 * @internal 같은 키 동치 테스트가 이 옵션으로 기준 결과를 만든다.
 */
export const YAML_OPTIONS: ParseOptions & DocumentOptions & SchemaOptions = {
  version: '1.2',
  schema: 'core',
  merge: false,
  uniqueKeys: false,
  prettyErrors: false,
  customTags: [],
};

interface ParsedYamlFile {
  name: string;
  doc: Document.Parsed;
  lineCounter: LineCounter;
  value: Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

type YamlErrors = LimitedErrors<ProcedureBookDefinitionErrorItem>;

function errorAt(
  file: { name: string; lineCounter: LineCounter },
  offset: number | undefined,
  path: DefinitionPath,
  text: DefinitionErrorText,
): ProcedureBookDefinitionErrorItem {
  if (offset === undefined) {
    return { file: file.name, ...pathFields(path), ...text };
  }
  const { line, col } = file.lineCounter.linePos(offset);
  return { file: file.name, line, column: col, ...pathFields(path), ...text };
}

function yamlErrorText(error: YAMLError): DefinitionErrorText {
  switch (error.code) {
    case 'DUPLICATE_KEY':
      return definitionErrorText('yaml-duplicate-key');
    case 'MULTIPLE_DOCS':
      return definitionErrorText('yaml-multiple-documents');
    default:
      return definitionErrorText('yaml-syntax', { detail: error.message });
  }
}

function nodeStart(node: unknown): number | undefined {
  return isNode(node) && node.range ? node.range[0] : undefined;
}

/**
 * YAML 문법 · 태그 · 별칭 · 키를 본다. 값으로 바꾸기 전에 막아야 하는 것들이다.
 * 별칭은 문서에 적힌 수를 센다. 펼친 크기는 구조 검사의 값 개수 한도가 따로 막는다.
 * 에러가 한도를 넘으면 멈춘다.
 */
function collectYamlProblems(
  file: { name: string; lineCounter: LineCounter },
  doc: Document.Parsed,
  errors: YamlErrors,
): void {
  for (const problem of [...doc.errors, ...doc.warnings]) {
    // 풀리지 않은 태그는 아래 방문이 태그 이름과 함께 알린다.
    if (problem.code === 'TAG_RESOLVE_FAILED') continue;
    errors.add(() => errorAt(file, problem.pos[0], [], yamlErrorText(problem)));
    if (errors.isOver) return;
  }

  let aliasCount = 0;
  visit(doc, (_key, node) => {
    if (errors.isOver) return visit.BREAK;
    if (isAlias(node)) {
      aliasCount += 1;
      if (aliasCount === MAX_ALIAS_COUNT + 1) {
        errors.add(() =>
          errorAt(
            file,
            nodeStart(node),
            [],
            definitionErrorText('yaml-too-many-aliases', {
              max: MAX_ALIAS_COUNT,
            }),
          ),
        );
      }
      return undefined;
    }
    if (isPair(node)) {
      if (node.key !== null && !isScalar(node.key)) {
        errors.add(() =>
          errorAt(
            file,
            nodeStart(node.key),
            [],
            definitionErrorText('yaml-non-string-key'),
          ),
        );
      }
      return undefined;
    }
    const tag = isNode(node) ? node.tag : undefined;
    if (tag !== undefined && !CORE_SCHEMA_TAGS.has(tag)) {
      errors.add(() =>
        errorAt(
          file,
          nodeStart(node),
          [],
          definitionErrorText('yaml-custom-tag', { tag }),
        ),
      );
    }
    return undefined;
  });
}

/**
 * 한 맵 안에 같은 키가 있는지. yaml 의 `uniqueKeys` 판정과 같은 기준이다. 스칼라 키끼리 값이 `===` 로 같으면 같은 키이고
 * 컬렉션 · 별칭 키는 어떤 키와도 같지 않다.
 * yaml 라이브러리의 내부 규칙을 따라 한 것이라 yaml 버전을 올릴 때 `procedure-book-yaml-duplicate-keys.spec.ts` 의 동치 테스트가 통과해야 한다. `Set` 은 NaN 끼리 같다고 보지만 `===` 는 다르다고 보므로 NaN 키는 건너뛴다.
 */
function hasDuplicateKey(doc: Document.Parsed): boolean {
  let found = false;
  visit(doc, {
    Map(_key, map) {
      const seen = new Set<unknown>();
      for (const pair of map.items) {
        if (!isScalar(pair.key)) continue;
        const value = pair.key.value;
        if (typeof value === 'number' && Number.isNaN(value)) continue;
        if (seen.has(value)) {
          found = true;
          return visit.BREAK;
        }
        seen.add(value);
      }
      return undefined;
    },
  });
  return found;
}

/**
 * YAML 문서 하나를 읽는다. 결과(에러 · 경고의 코드 · 위치 · 문구와 값)는 yaml 의 같은 키 판정을 켜고 읽은 결과와 같다.
 * 판정을 끄고 읽은 뒤 같은 키가 있을 때만 판정을 켜고 다시 읽는다. 같은 키가 있는 파일은 가져오기가 거절하므로
 * 다시 읽는 비용은 거절할 파일에만 든다. 오래 걸리면 `ProcedureBookYamlImporter` 가 시간 상한으로 끊는다.
 *
 * @internal 가져오기 안에서만 쓴다. 테스트가 판정을 켜고 읽은 결과와 견주려고 내보낸다.
 */
export function parseProcedureBookYamlDocument(content: string): {
  doc: Document.Parsed;
  lineCounter: LineCounter;
} {
  const lineCounter = new LineCounter();
  const doc = parseDocument(content, { ...YAML_OPTIONS, lineCounter });
  if (!hasDuplicateKey(doc)) {
    return { doc, lineCounter };
  }
  const strictLineCounter = new LineCounter();
  return {
    doc: parseDocument(content, {
      ...YAML_OPTIONS,
      uniqueKeys: true,
      lineCounter: strictLineCounter,
    }),
    lineCounter: strictLineCounter,
  };
}

/** 파일 하나를 읽는다. 에러가 있으면 `errors` 에 더하고 `undefined` 를 돌려준다. */
function parseYamlFile(
  file: ProcedureBookYamlFile,
  errors: YamlErrors,
): ParsedYamlFile | undefined {
  const { doc, lineCounter } = parseProcedureBookYamlDocument(file.content);
  const where = { name: file.name, lineCounter };

  const errorsBefore = errors.total;
  collectYamlProblems(where, doc, errors);
  if (errors.total > errorsBefore) return undefined;

  let value: unknown;
  try {
    // yaml 의 별칭 판정(maxAliasCount)은 끈다. 그 판정은 앵커마다 누적 별칭 수를 곱해 보므로 별칭이 100개 이하인
    // 파일도 막는다. 별칭 수는 collectYamlProblems 가 세고, 펼친 크기는 구조 검사의 값 개수 한도가 막는다.
    // toJS 는 별칭 자리에 앵커의 값을 그대로 넣으므로 여기서는 펼치지 않는다.
    value = doc.toJS({ maxAliasCount: -1 });
  } catch (err) {
    errors.add(() =>
      errorAt(
        where,
        nodeStart(doc.contents),
        [],
        definitionErrorText('yaml-conversion', {
          detail: (err as Error).message,
        }),
      ),
    );
    return undefined;
  }

  if (value === null || value === undefined) {
    // 빈 파일 · 주석만 있는 파일은 최상위 키가 없는 것으로 본다.
    value = {};
  }
  if (!isPlainObject(value)) {
    errors.add(() =>
      errorAt(
        where,
        nodeStart(doc.contents),
        [],
        definitionErrorText('yaml-root-not-map'),
      ),
    );
    return undefined;
  }
  return { name: file.name, doc, lineCounter, value };
}

/** 맵마다 키 문자열에서 그 키의 첫 쌍으로 가는 색인. 에러마다 맵을 처음부터 훑지 않게 한다. */
const mapKeyIndexes = new WeakMap<
  YAMLMap<unknown, unknown>,
  Map<string, Pair<unknown, unknown>>
>();

/** 키를 문자열로 바꿔 `segment` 와 같은 첫 쌍. 스칼라가 아닌 키는 보지 않는다. */
function findPair(
  map: YAMLMap<unknown, unknown>,
  segment: string | number,
): Pair<unknown, unknown> | undefined {
  let index = mapKeyIndexes.get(map);
  if (index === undefined) {
    index = new Map();
    for (const item of map.items) {
      if (!isScalar(item.key)) continue;
      const key = String(item.key.value);
      if (!index.has(key)) index.set(key, item);
    }
    mapKeyIndexes.set(map, index);
  }
  return index.get(String(segment));
}

/**
 * 파일 안에서 경로가 가리키는 자리의 시작 오프셋. 경로 끝까지 가지 못하면 닿은 가장 깊은 자리를 준다.
 * `atKey` 면 마지막 조각의 값이 아니라 키를 가리킨다.
 */
function findOffset(
  doc: Document.Parsed,
  path: DefinitionPath,
  atKey: boolean,
): number | undefined {
  let node: unknown = doc.contents;
  let offset = nodeStart(node);
  for (let index = 0; index < path.length; index += 1) {
    if (isAlias(node)) {
      node = node.resolve(doc);
    }
    const segment = path[index];
    const isLast = index === path.length - 1;
    if (isMap(node)) {
      const pair = findPair(node, segment);
      if (pair === undefined) break;
      const keyStart = nodeStart(pair.key);
      if (isLast && atKey && keyStart !== undefined) return keyStart;
      node = pair.value;
      offset = nodeStart(pair.value) ?? keyStart ?? offset;
    } else if (isSeq(node) && typeof segment === 'number') {
      const item: unknown = node.items[segment];
      if (item === undefined) break;
      node = item;
      offset = nodeStart(item) ?? offset;
    } else {
      break;
    }
  }
  return offset;
}

function mixedFormatErrors(
  merged: Record<string, unknown>,
  origin: Map<string, ParsedYamlFile>,
): YamlErrors {
  const isClemvion = Object.hasOwn(merged, 'formatVersion');
  const offending = isClemvion
    ? AGENT_DEMO_ONLY_TOP_KEYS
    : CLEMVION_ONLY_TOP_KEYS;
  const text = definitionErrorText(
    isClemvion ? 'mixed-formats' : 'missing-format-version',
  );
  const errors: YamlErrors = new LimitedErrors();
  for (const key of offending) {
    if (!Object.hasOwn(merged, key)) continue;
    const file = origin.get(key);
    if (file === undefined) continue;
    errors.add(() =>
      errorAt(file, findOffset(file.doc, [key], true), [key], text),
    );
  }
  return errors;
}

/** 파일들의 최상위 키를 합친다. 같은 키가 두 파일에 있으면 뒤 파일의 자리를 에러로 모은다. */
function mergeTopLevelKeys(parsedFiles: readonly ParsedYamlFile[]): {
  merged: Record<string, unknown>;
  origin: Map<string, ParsedYamlFile>;
  errors: YamlErrors;
} {
  const errors: YamlErrors = new LimitedErrors();
  const mergedEntries: [string, unknown][] = [];
  const origin = new Map<string, ParsedYamlFile>();
  for (const file of parsedFiles) {
    for (const [key, value] of Object.entries(file.value)) {
      const first = origin.get(key);
      if (first !== undefined) {
        errors.add(() =>
          errorAt(
            file,
            findOffset(file.doc, [key], true),
            [key],
            definitionErrorText('duplicate-top-level-key', {
              key,
              file: first.name,
            }),
          ),
        );
        continue;
      }
      origin.set(key, file);
      mergedEntries.push([key, value]);
    }
  }
  // fromEntries 는 '__proto__' 도 일반 키로 만든다. 그 키는 구조 검사가 막는다.
  return { merged: Object.fromEntries(mergedEntries), origin, errors };
}

/** `formatVersion` 이 있으면 clemvion 형식, 없으면 agent-demo 형식이다. */
function detectFormat(
  merged: Record<string, unknown>,
): ProcedureBookSourceFormat {
  return Object.hasOwn(merged, 'formatVersion') ? 'clemvion' : 'agent-demo';
}

/** 구조 검사 이슈를 파일 이름 · 줄 · 열이 붙은 가져오기 에러로 바꾼다. */
function toImportError(
  issue: DefinitionIssue,
  toSourcePath: (path: DefinitionPath) => DefinitionPath | undefined,
  origin: ReadonlyMap<string, ParsedYamlFile>,
): ProcedureBookDefinitionErrorItem {
  const sourcePath = toSourcePath(issue.path);
  const file =
    sourcePath !== undefined && sourcePath.length > 0
      ? origin.get(String(sourcePath[0]))
      : undefined;
  if (sourcePath === undefined || file === undefined) {
    return { ...pathFields(sourcePath ?? issue.path), ...issue.text };
  }
  return errorAt(
    file,
    findOffset(file.doc, sourcePath, issue.atKey === true),
    sourcePath,
    issue.text,
  );
}

function failed(errors: YamlErrors, exact: boolean): ProcedureBookImportResult {
  return { ok: false, ...toErrorList(errors, errors.items, exact) };
}

/**
 * YAML 파일들을 가져와 정규형 정의를 만든다.
 *
 * 1. 파일마다 YAML 을 읽는다. 문법 오류, 사용자 정의 태그, 100개를 넘는 별칭, 문자열이 아닌 키는 구조 에러다.
 * 2. 파일들의 최상위 키를 합친다. 같은 최상위 키가 두 파일에 있으면 구조 에러다.
 * 3. `formatVersion` 이 있으면 clemvion 형식, 없으면 agent-demo 형식이다. 두 형식의 최상위 키가 섞이면 구조 에러다.
 * 4. agent-demo 형식이면 이름 대응표대로 바꾼다.
 * 5. 구조를 보고 정규형으로 만든다. 에러마다 파일 이름 · 줄 · 열 · 정의 안 경로를 단다.
 *
 * 에러는 한도까지만 만든다. 1 에서 한도를 넘으면 그 자리에서 멈추고 뒤 파일은 읽지 않는다. 이 함수는 워커에서 돌고 결과를
 * 복제해 넘기므로 응답을 만들 때 자르면 늦다.
 */
export function importProcedureBookYaml(
  files: readonly ProcedureBookYamlFile[],
): ProcedureBookImportResult {
  const yamlErrors: YamlErrors = new LimitedErrors();
  const parsedFiles: ParsedYamlFile[] = [];
  for (const file of files) {
    const parsed = parseYamlFile(file, yamlErrors);
    if (yamlErrors.isOver) break;
    if (parsed !== undefined) parsedFiles.push(parsed);
  }
  if (yamlErrors.total > 0) return failed(yamlErrors, !yamlErrors.isOver);

  const { merged, origin, errors: repeated } = mergeTopLevelKeys(parsedFiles);
  if (repeated.total > 0) return failed(repeated, true);

  const mixed = mixedFormatErrors(merged, origin);
  if (mixed.total > 0) return failed(mixed, true);

  const format = detectFormat(merged);
  let candidate: Record<string, unknown> = merged;
  let toSourcePath = (path: DefinitionPath): DefinitionPath | undefined => path;
  if (format === 'agent-demo') {
    const conversion = convertAgentDemoBundle(merged);
    candidate = conversion.definition;
    toSourcePath = conversion.toSourcePath;
  }

  const result = checkDefinitionStructure(candidate);
  if (!result.ok) {
    const errors = result.issues.items.map((issue) =>
      toImportError(issue, toSourcePath, origin),
    );
    return { ok: false, ...toErrorList(result.issues, errors, result.exact) };
  }
  return { ok: true, definition: result.definition, format };
}

/**
 * 정의를 clemvion 형식 YAML 파일 하나로 내보낸다. 내용은 정규형이고 다시 가져오면 같은 정규형이 된다.
 * agent-demo 형식으로는 내보내지 않는다.
 *
 * @throws ProcedureBookDefinitionInvalidError 정의의 구조가 틀렸을 때
 */
export function exportProcedureBookYaml(definition: unknown): string {
  const result = normalizeProcedureBookDefinition(definition);
  if (!result.ok) {
    throw new ProcedureBookDefinitionInvalidError(result.errors);
  }
  return stringify(result.definition, {
    version: '1.2',
    // 같은 객체를 두 번 만나도 앵커 · 별칭을 만들지 않는다. 별칭 수 한도에 걸리지 않게 한다.
    aliasDuplicateObjects: false,
    // 긴 문자열을 접지 않는다. 접은 줄은 다시 읽을 때 공백이 달라질 수 있다.
    lineWidth: 0,
  });
}
