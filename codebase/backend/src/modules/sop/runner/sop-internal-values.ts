/**
 * 내부용 필드(도구 계약의 `internal: true`)를 읽는 값 가리기.
 * 근거: NERV `CLE-SOP-BOOK-CHECK-DEFINITION` 「내부용 필드를 읽는 값의 기본값」.
 */
import type {
  CompiledProcedureBook,
  ProcedureBookAcquireStep,
  ProcedureBookTool,
} from '../book';

/** `path` 의 첫 이름이 내부용 필드인가. `fields` 는 계약의 `output` 이나 `rows` 다. */
export function isInternalField(
  fields: ProcedureBookTool['output'] | undefined,
  path: string,
): boolean {
  const head = /^[^.[]+/.exec(path)?.[0];
  return head !== undefined && fields?.[head]?.internal === true;
}

/**
 * 내부용 필드를 읽는 값의 이름. 요청 건의 값은 절차를 옮겨도 이름으로 이어지므로 절차집 전체에서 모은다. 조회 단계와
 * 출력 매핑을 보는 기준은 runner 가 도구 응답에서 읽은 값에 내부용 표시를 붙이는 기준과 같다.
 *
 * 정의 검사 `ask-internal-identifier` 의 `internalNeedNames` 와는 다르다. 그 검사는 조회 단계에 `path` 가 있으면
 * `pick` 을 보지 않는다(Task `CLE-T-0AHGNH`).
 */
export function needNamesReadingInternalField(
  book: Pick<CompiledProcedureBook, 'procedures' | 'tools'>,
): ReadonlySet<string> {
  const names = new Set<string>();
  const toolOf = (id: string | undefined): ProcedureBookTool | undefined =>
    book.tools.find((tool) => tool.id === id);
  const addOutputs = (
    toolId: string | undefined,
    outputs: Record<string, string> | undefined,
  ): void => {
    for (const [name, path] of Object.entries(outputs ?? {})) {
      if (isInternalField(toolOf(toolId)?.output, path)) names.add(name);
    }
  };
  for (const { needs, action, outputs } of book.procedures) {
    for (const [name, need] of Object.entries(needs)) {
      if (need.acquire.some((step) => readsInternalField(step, toolOf))) {
        names.add(name);
      }
    }
    addOutputs(action?.toolId, outputs);
    addOutputs(action?.outcomeCheck?.toolId, action?.outcomeCheck?.outputs);
  }
  return names;
}

function readsInternalField(
  step: ProcedureBookAcquireStep,
  toolOf: (id: string) => ProcedureBookTool | undefined,
): boolean {
  if (typeof step === 'string') return false;
  const tool = toolOf(step.api);
  return step.select
    ? isInternalField(tool?.rows, step.pick ?? '')
    : isInternalField(tool?.output, step.path ?? '');
}
