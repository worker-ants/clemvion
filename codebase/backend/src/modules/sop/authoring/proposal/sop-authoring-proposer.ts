/**
 * 원문 하나로 제안을 만든다. 근거: NERV `CLE-SOP-AUTHOR-PROPOSAL` 「단계」.
 *
 * 단계의 차례와 물을 것은 코드가 정한다. 모델은 도구를 받지 않고 다음에 할 일을 고르지 않는다.
 */
import type { ProcedureBookDefinition } from '../../book';
import type {
  SopAuthoringItem,
  SopAuthoringItemKind,
  SopAuthoringProgress,
  SopAuthoringProposal,
  SopAuthoringSourceText,
} from '../sop-authoring.types';
import {
  SOP_AUTHORING_ITEM_KINDS,
  type SopAuthoringUnreadPart,
} from '../sop-authoring.types';
import { SOP_AUTHORING_PARALLEL_CALLS } from '../sop-authoring.config';
import {
  SopAuthoringModelError,
  type SopAuthoringAsk,
} from '../sop-authoring-llm';
import type {
  SopAuthoringConceptAnswer,
  SopAuthoringProcedureAnswer,
} from './sop-authoring-answers';
import {
  locateQuotes,
  pickCandidates,
  type SopAuthoringOutline,
} from './sop-authoring-candidates';
import {
  SopAuthoringDocument,
  type SopAuthoringRange,
} from './sop-authoring-document';
import {
  SopAuthoringItemBuilder,
  type SopAuthoringFilled,
  type SopAuthoringKeyedCandidate,
  type SopAuthoringLinks,
  sopAuthoringTools,
} from './sop-authoring-items';
import {
  conceptQuestion,
  outlineQuestion,
  procedureQuestion,
  type SopAuthoringQuestion,
  type SopAuthoringReference,
} from './sop-authoring-prompts';

/** 칸 채우기에 주는 문서의 글자 수 */
const EXCERPT_CHARS = 4_000;

/** 답이 끊긴 조각을 나누는 횟수. 6,000자 조각이 3,000자, 1,500자가 된다. */
const MAX_SPLITS = 2;

export interface SopAuthoringProposeInput {
  source: SopAuthoringSourceText;
  /** 저장된 초안 */
  draft: ProcedureBookDefinition;
  maxItems: number;
  ask: SopAuthoringAsk;
  signal: AbortSignal;
  onProgress: (progress: SopAuthoringProgress) => void;
}

/**
 * @throws {SopAuthoringModelError} 제공자가 거절했거나 후보 뽑기가 모두 실패했다
 */
export async function proposeSopAuthoring(
  input: SopAuthoringProposeInput,
): Promise<SopAuthoringProposal> {
  const { draft, onProgress, maxItems } = input;
  const document = new SopAuthoringDocument(input.source);

  const chunks = document.chunks();
  onProgress({ phase: 'outlining', done: 0, total: chunks.length });
  const outlined = await runTogether(
    chunks,
    input.signal,
    (chunk, signal) => outline(document, chunk, input.ask, signal),
    (done, total) => onProgress({ phase: 'outlining', done, total }),
  );
  const outlines = outlined.flatMap((result) => result.outlines);
  if (outlines.length === 0) throw new SopAuthoringModelError('no_outline');
  const savedConcepts = conceptsOf(draft);
  const picked = pickCandidates(
    document,
    outlines,
    savedConcepts.map(({ label }) => label),
    maxItems,
  );
  const candidates = withKeys(picked.candidates);

  const saved = savedConcepts.map(({ id, label }, index) => ({
    ref: `saved-${index + 1}`,
    name: label,
    id,
  }));
  const context: FillContext = {
    document,
    candidates,
    saved,
    tools: sopAuthoringTools(draft.tools),
    ask: input.ask,
  };
  const toFill = [...candidates.procedure, ...candidates.concept].filter(
    // 근거가 없으면 고를 수 없는 항목이라 묻지 않는다.
    ({ evidence }) => evidence.length > 0,
  );
  onProgress({ phase: 'filling', done: 0, total: toFill.length });
  const filled: Filled = { procedure: new Map(), concept: new Map() };
  await runTogether(
    toFill,
    input.signal,
    (candidate, signal) => fill(context, candidate, filled, signal),
    (done, total) => onProgress({ phase: 'filling', done, total }),
  );

  onProgress({ phase: 'assembling', done: 0, total: 0 });
  const builder = new SopAuthoringItemBuilder(document, draft);
  return {
    items: buildItems(builder, candidates, filled, saved),
    neededTools: builder.neededTools,
    droppedItemCount: picked.dropped,
    unreadParts: outlined
      .flatMap((result) => result.unread)
      .map((chunk) => unreadPart(document, chunk)),
  };
}

/* ─────────── 후보 뽑기 ─────────── */

interface OutlineResult {
  outlines: SopAuthoringOutline[];
  unread: SopAuthoringRange[];
}

/** 조각 하나에 묻는다. 답이 끊기면 둘로 나눠 따로 묻는다. */
async function outline(
  document: SopAuthoringDocument,
  chunk: SopAuthoringRange,
  ask: SopAuthoringAsk,
  signal: AbortSignal,
  splits = 0,
): Promise<OutlineResult> {
  const answer = await ask(outlineQuestion(document.slice(chunk)), signal);
  if (answer.ok) {
    const { candidates } = answer.value;
    return { outlines: [{ chunk, candidates }], unread: [] };
  }
  if (answer.reason !== 'length' || splits >= MAX_SPLITS) {
    return { outlines: [], unread: [chunk] };
  }
  const result: OutlineResult = { outlines: [], unread: [] };
  for (const half of document.halve(chunk)) {
    const part = await outline(document, half, ask, signal, splits + 1);
    result.outlines.push(...part.outlines);
    result.unread.push(...part.unread);
  }
  return result;
}

/** 조각의 첫 글자가 있는 절과 쪽 */
function unreadPart(
  document: SopAuthoringDocument,
  chunk: SopAuthoringRange,
): SopAuthoringUnreadPart {
  const text = document.slice(chunk);
  return document.place(chunk.start + text.length - text.trimStart().length);
}

/** 분류할 수 있는 클래스의 인스턴스 */
function conceptsOf(
  draft: ProcedureBookDefinition,
): { id: string; label: string }[] {
  const classes = new Set(
    draft.ontology.classes
      .filter((item) => item.anchorable)
      .map((item) => item.id),
  );
  return draft.ontology.instances.filter((item) => classes.has(item.classId));
}

type KeyedCandidates = Record<
  SopAuthoringItemKind,
  SopAuthoringKeyedCandidate[]
>;

/** 종류마다 문서 순서로 `procedure-1` 같은 이름을 붙인다. */
function withKeys(
  candidates: readonly Omit<SopAuthoringKeyedCandidate, 'key'>[],
): KeyedCandidates {
  const keyed: KeyedCandidates = { procedure: [], concept: [], guide: [] };
  for (const candidate of candidates) {
    const same = keyed[candidate.kind];
    same.push({ ...candidate, key: `${candidate.kind}-${same.length + 1}` });
  }
  return keyed;
}

/* ─────────── 칸 채우기 ─────────── */

interface FillContext {
  document: SopAuthoringDocument;
  candidates: KeyedCandidates;
  saved: readonly (SopAuthoringReference & { id: string })[];
  tools: ProcedureBookDefinition['tools'];
  ask: SopAuthoringAsk;
}

/** 답을 받은 항목만 든다. */
interface Filled {
  procedure: Map<string, SopAuthoringFilled<SopAuthoringProcedureAnswer>>;
  concept: Map<string, SopAuthoringFilled<SopAuthoringConceptAnswer>>;
}

async function fill(
  context: FillContext,
  candidate: SopAuthoringKeyedCandidate,
  filled: Filled,
  signal: AbortSignal,
): Promise<void> {
  const { document, candidates, saved, tools } = context;
  const { key, name, kind } = candidate;
  const excerpt = document.excerpt(candidate.evidence, EXCERPT_CHARS);
  const others = candidates[kind]
    .filter((other) => other !== candidate)
    .map((other) => other.name);
  if (kind === 'concept') {
    const question = conceptQuestion({
      name,
      excerpt,
      otherConcepts: [...saved.map((concept) => concept.name), ...others],
    });
    const answer = await askFill(context, candidate, question, signal);
    if (answer) filled.concept.set(key, answer);
    return;
  }
  const question = procedureQuestion({
    name,
    excerpt,
    tools,
    concepts: [
      ...saved.map(reference),
      ...candidates.concept.map(keyReference),
    ],
    guides: candidates.guide.map(keyReference),
    otherProcedures: others,
  });
  const answer = await askFill(context, candidate, question, signal);
  if (answer) filled.procedure.set(key, answer);
}

const reference = ({ ref, name }: SopAuthoringReference) => ({ ref, name });
const keyReference = ({ key, name }: SopAuthoringKeyedCandidate) => ({
  ref: key,
  name,
});

async function askFill<T extends { quotes: string[] }>(
  { document, ask }: FillContext,
  { evidence }: SopAuthoringKeyedCandidate,
  question: SopAuthoringQuestion<T>,
  signal: AbortSignal,
): Promise<SopAuthoringFilled<T> | null> {
  const answer = await ask(question, signal);
  if (!answer.ok) return null;
  const { value } = answer;
  return {
    answer: value,
    ...locateQuotes(document, value.quotes, document.sectionsOf(evidence)),
  };
}

/* ─────────── 조립 ─────────── */

function buildItems(
  builder: SopAuthoringItemBuilder,
  candidates: KeyedCandidates,
  filled: Filled,
  saved: FillContext['saved'],
): SopAuthoringItem[] {
  const links: SopAuthoringLinks = {
    conceptKeys: new Set(candidates.concept.map(({ key }) => key)),
    guideKeys: new Set(candidates.guide.map(({ key }) => key)),
    savedConcepts: new Map(saved.map(({ ref, id }) => [ref, id])),
  };
  const build = (candidate: SopAuthoringKeyedCandidate): SopAuthoringItem => {
    const { key, kind } = candidate;
    if (kind === 'guide') return builder.guide(candidate);
    if (kind === 'concept') {
      return builder.concept(candidate, filled.concept.get(key) ?? null);
    }
    return builder.procedure(
      candidate,
      filled.procedure.get(key) ?? null,
      links,
    );
  };
  return SOP_AUTHORING_ITEM_KINDS.flatMap((kind) =>
    candidates[kind].map(build),
  );
}

/* ─────────── 함께 돌리기 ─────────── */

/**
 * `SOP_AUTHORING_PARALLEL_CALLS` 개씩 함께 돌리고 결과를 받은 순서대로 놓는다. 하나가 던지면 나머지를 끊고, 모두 멈춘 뒤에
 * 그 에러를 던진다.
 */
async function runTogether<T, R>(
  items: readonly T[],
  signal: AbortSignal,
  run: (item: T, signal: AbortSignal) => Promise<R>,
  onDone: (done: number, total: number) => void,
): Promise<R[]> {
  const stop = new AbortController();
  const both = AbortSignal.any([signal, stop.signal]);
  const results: R[] = [];
  let next = 0;
  let done = 0;
  let failure: { error: unknown } | null = null;
  const worker = async (): Promise<void> => {
    while (next < items.length && !failure) {
      const index = next;
      next += 1;
      try {
        results[index] = await run(items[index], both);
        done += 1;
        onDone(done, items.length);
      } catch (err) {
        failure ??= { error: err };
        stop.abort(err);
      }
    }
  };
  await Promise.all(
    Array.from({ length: SOP_AUTHORING_PARALLEL_CALLS }, worker),
  );
  if (failure) throw (failure as { error: unknown }).error;
  return results;
}
