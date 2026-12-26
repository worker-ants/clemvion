/**
 * 모델의 답을 제안 항목으로 만든다. 근거: NERV `CLE-SOP-AUTHOR-PROPOSAL` 「확인」 · 「제안의 모양」.
 *
 * 답에서 쓰는 것은 이름 · 설명 · 고른 도구와 값의 짝뿐이다. 자동화 수준, 값의 근거 요건, 값을 얻는 방법은 저장된 초안의
 * 도구 계약을 보고 코드가 정한다. 문서에 무엇이 적혀 있어도 이 값은 바뀌지 않는다.
 */
import {
  type ProcedureBookDefinition,
  type ProcedureBookDefinitionInput,
  procedureBookDefinitionSchema,
  type ProcedureBookTool,
} from '../../book';
import type {
  SopAuthoringItem,
  SopAuthoringItemKind,
  SopAuthoringNeededTool,
  SopAuthoringProblem,
} from '../sop-authoring.types';
import {
  SOP_AUTHORING_TOOL_NAME_CHARS,
  type SopAuthoringConceptAnswer,
  type SopAuthoringNeedAnswer,
  type SopAuthoringProcedureAnswer,
} from './sop-authoring-answers';
import {
  sopAuthoringNameKey,
  type SopAuthoringCandidate,
} from './sop-authoring-candidates';
import {
  mergeSopAuthoringRanges,
  type SopAuthoringDocument,
  type SopAuthoringRange,
} from './sop-authoring-document';
import { numbersNotInEvidence } from './sop-authoring-numbers';

/** 안내 문서가 아닌 항목이 저장하는 근거 문장의 수 */
const MAX_EVIDENCE = 8;

const MAX_GUIDE_BODY_CHARS = 2_000;

/** 승인 검증이 받는 절차 ID 의 길이(`procedure-id-too-long`) */
const MAX_PROCEDURE_ID_CHARS = 32;
const MAX_OTHER_ID_CHARS = 60;

const ID_PREFIX: Readonly<Record<SopAuthoringItemKind, string>> = {
  procedure: '',
  concept: 'inq.',
  guide: 'kb.',
};

/** 저장된 초안에 분류할 수 있는 클래스가 없을 때 제안 개념에 적는 클래스. 더할 때 브라우저가 클래스를 함께 만든다. */
export const SOP_AUTHORING_CONCEPT_CLASS = '문의유형';

/** 모델에 칸을 묻지 않는 안내 문서의 답. 묻고 답을 받지 못한 것(null)과 구별한다. */
const NOTHING_TO_FILL: SopAuthoringFilled<null> = {
  answer: null,
  evidence: [],
  dropped: 0,
};

type ProcedureInput = NonNullable<
  ProcedureBookDefinitionInput['procedures']
>[number];
type NeedInput = NonNullable<ProcedureInput['needs']>[string];

/** 후보와 그 후보를 가리키는 `key` */
export interface SopAuthoringKeyedCandidate extends SopAuthoringCandidate {
  key: string;
}

/** 답에서 가리킨 이름을 제안 항목이나 저장된 개념으로 되돌리는 데 쓴다. */
export interface SopAuthoringLinks {
  conceptKeys: ReadonlySet<string>;
  guideKeys: ReadonlySet<string>;
  /** 칸 채우기에 준 이름에서 저장된 개념의 ID 로 */
  savedConcepts: ReadonlyMap<string, string>;
}

/** 칸 채우기에서 받은 답과 그 답의 인용문을 확인한 결과 */
export interface SopAuthoringFilled<T> {
  answer: T;
  evidence: readonly SopAuthoringRange[];
  dropped: number;
}

export class SopAuthoringItemBuilder {
  private readonly usedIds = new Set<string>();
  private readonly conceptClass: string;
  private readonly tools: ReadonlyMap<string, ProcedureBookTool>;
  private readonly needed = new Map<string, SopAuthoringNeededTool>();

  /** `draft` 는 저장된 초안이다. */
  constructor(
    private readonly document: SopAuthoringDocument,
    draft: Pick<ProcedureBookDefinition, 'ontology' | 'tools'>,
  ) {
    this.conceptClass =
      draft.ontology.classes.find((item) => item.anchorable)?.id ??
      SOP_AUTHORING_CONCEPT_CLASS;
    this.tools = new Map(
      sopAuthoringTools(draft.tools).map((tool) => [tool.id, tool]),
    );
  }

  /** 저장된 초안에 맞는 계약이 없어 직접 만들어야 하는 도구 */
  get neededTools(): SopAuthoringNeededTool[] {
    return [...this.needed.values()];
  }

  /** `filled` 가 null 이면 칸을 채우지 못한 것이다. */
  procedure(
    candidate: SopAuthoringKeyedCandidate,
    filled: SopAuthoringFilled<SopAuthoringProcedureAnswer> | null,
    links: SopAuthoringLinks,
  ): SopAuthoringItem {
    const answer = filled?.answer;
    const tool = answer && this.tools.get(answer.toolId);
    if (answer && !tool) this.needTool(candidate.key, answer);
    const { needs, params, written } = fillNeeds(answer, tool);
    const definition: ProcedureInput = {
      id: this.idFor('procedure', answer?.idName || candidate.idName),
      label: candidate.name,
      entry: true,
      ...(answer ? { semanticCondition: answer.semanticCondition } : {}),
      needs,
      automation: tool && tool.type !== 'read' ? 'approve' : 'auto',
      ...(tool ? { action: { toolId: tool.id, type: tool.type, params } } : {}),
    };
    return this.item(candidate, filled, {
      definition: { procedures: [definition] },
      written: [candidate.name, answer?.semanticCondition ?? '', ...written],
      conceptKeys: known(answer?.concepts, links.conceptKeys),
      guideKeys: known(answer?.guides, links.guideKeys),
      existingConceptIds: [
        ...new Set(
          (answer?.concepts ?? []).flatMap(
            (ref) => links.savedConcepts.get(ref) ?? [],
          ),
        ),
      ],
    });
  }

  concept(
    candidate: SopAuthoringKeyedCandidate,
    filled: SopAuthoringFilled<SopAuthoringConceptAnswer> | null,
  ): SopAuthoringItem {
    const description = filled?.answer.description;
    const instance = {
      id: this.idFor('concept', filled?.answer.idName || candidate.idName),
      classId: this.conceptClass,
      label: candidate.name,
      ...(description ? { description } : {}),
    };
    return this.item(candidate, filled, {
      definition: { ontology: { instances: [instance] } },
      written: [candidate.name, description ?? ''],
    });
  }

  /** 안내 문서의 본문은 확인한 근거 문장을 원문 순서로 이은 것이다. 모델이 쓴 글을 넣지 않는다. */
  guide(candidate: SopAuthoringKeyedCandidate): SopAuthoringItem {
    const { used, truncated } = this.guideSentences(candidate.evidence);
    const guide = {
      id: this.idFor('guide', candidate.idName),
      title: candidate.name,
      body: used.map((range) => this.document.slice(range)).join('\n'),
    };
    return {
      ...this.item(candidate, NOTHING_TO_FILL, {
        definition: { guides: [guide] },
        written: [candidate.name],
        evidence: used,
      }),
      truncated,
    };
  }

  private item(
    candidate: SopAuthoringKeyedCandidate,
    filled: SopAuthoringFilled<unknown> | null,
    made: {
      definition: Omit<ProcedureBookDefinitionInput, 'formatVersion'>;
      /** 수를 확인할 글 */
      written: readonly string[];
      evidence?: readonly SopAuthoringRange[];
    } & Partial<
      Pick<SopAuthoringItem, 'conceptKeys' | 'guideKeys' | 'existingConceptIds'>
    >,
  ): SopAuthoringItem {
    const evidence = (
      made.evidence ??
      pickEvidence([...(filled?.evidence ?? []), ...candidate.evidence])
    ).map((range) => this.document.evidence(range));
    const problems: SopAuthoringProblem[] = [];
    if (evidence.length === 0) {
      problems.push({ code: 'SOP_AUTHORING_EVIDENCE_NOT_FOUND', params: {} });
    } else if (!filled) {
      problems.push({ code: 'SOP_AUTHORING_ITEM_NOT_FILLED', params: {} });
    } else {
      const numbers = numbersNotInEvidence(
        made.written,
        evidence.map(({ text }) => text),
      );
      if (numbers.length > 0) {
        problems.push({
          code: 'SOP_AUTHORING_NUMBER_NOT_IN_EVIDENCE',
          params: { numbers },
        });
      }
    }
    const { definition, valid } = readItem(made.definition);
    if (!valid)
      problems.push({ code: 'SOP_AUTHORING_ITEM_INVALID', params: {} });
    return {
      key: candidate.key,
      kind: candidate.kind,
      definition,
      conceptKeys: made.conceptKeys ?? [],
      guideKeys: made.guideKeys ?? [],
      existingConceptIds: made.existingConceptIds ?? [],
      evidence,
      droppedQuoteCount: candidate.dropped + (filled?.dropped ?? 0),
      truncated: false,
      problems,
    };
  }

  /** 소문자 · 숫자 · 붙임표만 남긴 ID. 제안 안에서 겹치면 `-2`, `-3` 을 붙인다. */
  private idFor(kind: SopAuthoringItemKind, idName: string): string {
    const max =
      kind === 'procedure' ? MAX_PROCEDURE_ID_CHARS : MAX_OTHER_ID_CHARS;
    const base =
      idName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-/, '') || kind;
    for (let turn = 1; ; turn += 1) {
      const suffix = turn === 1 ? '' : `-${turn}`;
      const body = base.slice(0, max - suffix.length).replace(/-$/, '');
      const id = `${ID_PREFIX[kind]}${body || kind}${suffix}`;
      if (this.usedIds.has(id)) continue;
      this.usedIds.add(id);
      return id;
    }
  }

  private guideSentences(evidence: readonly SopAuthoringRange[]): {
    used: SopAuthoringRange[];
    truncated: boolean;
  } {
    const used: SopAuthoringRange[] = [];
    let left = MAX_GUIDE_BODY_CHARS;
    for (const range of evidence) {
      const gap = used.length > 0 ? 1 : 0;
      const sentences = this.document.sentences(range);
      const start = sentences[0]?.start ?? range.start;
      const last = sentences.findLast(
        (sentence) => sentence.end - start + gap <= left,
      );
      if (last) {
        used.push({ start, end: last.end });
        left -= last.end - start + gap;
      }
      if (last !== sentences.at(-1)) {
        if (used.length === 0) used.push(this.document.cutAt(range, left));
        return { used, truncated: true };
      }
    }
    return { used, truncated: false };
  }

  private needTool(key: string, answer: SopAuthoringProcedureAnswer): void {
    const name = answer.neededToolName || answer.toolId;
    if (!name) return;
    const nameKey = sopAuthoringNameKey(name);
    const same = this.needed.get(nameKey);
    if (same) {
      same.itemKeys.push(key);
      same.purpose ||= answer.neededToolPurpose;
      return;
    }
    this.needed.set(nameKey, {
      name: [...name].slice(0, SOP_AUTHORING_TOOL_NAME_CHARS).join(''),
      purpose: answer.neededToolPurpose,
      itemKeys: [key],
    });
  }
}

/** 제안에 연결할 수 있는 도구. 안내 문서 검색용 계약은 절차의 실행에 쓰지 못한다. */
export const sopAuthoringTools = (
  tools: readonly ProcedureBookTool[],
): ProcedureBookTool[] => tools.filter((tool) => tool.returns !== 'guides');

/** 앞에서부터 상한까지 고르고 원문 순서로 놓는다. 겹치는 문장은 하나로 센다. */
function pickEvidence(
  ranges: readonly SopAuthoringRange[],
): SopAuthoringRange[] {
  let picked: SopAuthoringRange[] = [];
  for (const range of ranges) {
    const next = mergeSopAuthoringRanges([...picked, range]);
    if (next.length <= MAX_EVIDENCE) picked = next;
  }
  return picked;
}

const known = (
  refs: readonly string[] | undefined,
  keys: ReadonlySet<string>,
): string[] => [...new Set(refs ?? [])].filter((ref) => keys.has(ref));

/** 필요한 값과 도구 입력의 짝을 만든다. `written` 은 모델이 쓴 설명과 고를 값이다. */
function fillNeeds(
  answer: SopAuthoringProcedureAnswer | undefined,
  tool: ProcedureBookTool | undefined,
): {
  needs: Record<string, NeedInput>;
  params: Record<string, string>;
  written: string[];
} {
  const answers = new Map<string, SopAuthoringNeedAnswer>();
  for (const need of answer?.needs ?? []) {
    const name = needName(need.name);
    if (name && !answers.has(name)) answers.set(name, need);
  }
  const params = new Map<string, string>();
  for (const { input, need } of answer?.params ?? []) {
    const name = needName(need);
    if (tool && Object.hasOwn(tool.input, input) && answers.has(name)) {
      if (!params.has(input)) params.set(input, name);
    }
  }
  const inputs = Object.entries(tool?.input ?? {});
  for (const [input, field] of inputs) {
    if (field.optional === true || params.has(input)) continue;
    const name = uniqueName(needName(input) || 'value', answers);
    answers.set(name, { name, kind: field.kind, description: '', values: [] });
    params.set(input, name);
  }
  const written: string[] = [];
  const needs = [...answers].map(([name, need]): [string, NeedInput] => {
    const field = inputs.find(([input]) => params.get(input) === name)?.[1];
    const type = needType(need, field);
    written.push(need.description);
    if (type.values && !field?.values) written.push(...type.values);
    const strict = field !== undefined && tool?.type !== 'read';
    return [
      name,
      {
        type,
        ...(need.description ? { description: need.description } : {}),
        grounding: strict ? 'strict' : 'loose',
        acquire: [type.values && !strict ? 'classify' : 'extract', 'ask'],
      },
    ];
  });
  return {
    needs: Object.fromEntries(needs),
    params: Object.fromEntries(params),
    written,
  };
}

/** 도구 입력에 고를 값이나 수 · 참거짓 종류가 있으면 그것을 따른다. */
function needType(
  need: SopAuthoringNeedAnswer,
  field: ProcedureBookTool['input'][string] | undefined,
): NeedInput['type'] & { values?: string[] } {
  if (field?.values?.length) return { kind: field.kind, values: field.values };
  if (field?.kind === 'number' || field?.kind === 'boolean') {
    return { kind: field.kind };
  }
  const values = [...new Set(need.values.filter((value) => value !== ''))];
  if (need.kind !== 'enum') return { kind: need.kind };
  return values.length > 0 ? { kind: 'enum', values } : { kind: 'string' };
}

/** `$` 로 시작하는 값 식은 로그인한 사용자 같은 다른 뜻이라 값의 이름으로 쓰지 않는다. */
const needName = (name: string): string => name.replace(/^[$\s]+/, '').trim();

function uniqueName(base: string, taken: ReadonlyMap<string, unknown>): string {
  let name = base;
  for (let turn = 2; taken.has(name); turn += 1) name = `${base}-${turn}`;
  return name;
}

/** 항목 하나만 든 정의를 정의 스키마로 읽는다. 맞지 않으면 만든 그대로 남긴다. */
function readItem(input: Omit<ProcedureBookDefinitionInput, 'formatVersion'>): {
  definition: Record<string, unknown>;
  valid: boolean;
} {
  const parsed = procedureBookDefinitionSchema.safeParse({
    formatVersion: 1,
    ...input,
  });
  const { procedures, guides, ontology } = parsed.success ? parsed.data : input;
  const [item] = [
    ...(procedures ?? []),
    ...(guides ?? []),
    ...(ontology?.instances ?? []),
  ];
  return { definition: { ...item }, valid: parsed.success };
}
