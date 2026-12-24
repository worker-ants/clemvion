/**
 * 내부용 필드(도구 계약의 `internal: true`)를 읽는 값 가리기. runner 는 이 판정으로 기본값에 내부용 표시를 붙이고 정의
 * 검사 `ask-internal-identifier` 는 고객에게 물을 수 없는 값을 찾는다.
 *
 * 계약의 필드는 두 자리에 있다. `output` 은 응답 객체의 필드이고 `rows` 는 목록 응답의 행 필드다. 두 자리에 같은 이름의
 * 필드가 있고 한쪽만 내부용일 수 있어서 단계가 실제로 읽는 쪽 하나만 본다. 목록에서 고르는 조회 단계는 `rows` 를 읽고 그
 * 밖의 조회 단계와 출력 매핑은 `output` 을 읽는다.
 * 근거: NERV `CLE-SOP-BOOK-CHECK-DEFINITION` 「내부용 필드를 읽는 값의 기본값」 · 「목록에서 고르는 값」.
 */
import type {
  ProcedureBookAcquireStep,
  ProcedureBookProcedure,
  ProcedureBookTool,
} from './procedure-book-definition.schema';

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
 * 원본 정의와 컴파일 결과를 모두 받는다. 상속은 필요한 값만 잇고 그 값은 상속한 절차에도 있으므로, 상속이 순환하지
 * 않으면 모은 이름이 같다. 순환하는 절차는 컴파일 결과에서 빠지고 정의 검사가 `extends-cycle` 오류를 낸다.
 */
export function needNamesReadingInternalField(book: {
  procedures: readonly Pick<
    ProcedureBookProcedure,
    'needs' | 'action' | 'outputs'
  >[];
  tools: readonly ProcedureBookTool[];
}): ReadonlySet<string> {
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
      if (need.acquire.some((step) => stepReadsInternalField(step, toolOf))) {
        names.add(name);
      }
    }
    addOutputs(action?.toolId, outputs);
    addOutputs(action?.outcomeCheck?.toolId, action?.outcomeCheck?.outputs);
  }
  return names;
}

/** 조회 단계가 내부용 필드를 읽는가. 목록에서 고르면 행 필드(`rows`)를, 아니면 출력 필드(`output`)를 본다. */
export function stepReadsInternalField(
  step: ProcedureBookAcquireStep,
  toolOf: (id: string) => ProcedureBookTool | undefined,
): boolean {
  if (typeof step === 'string') return false;
  const tool = toolOf(step.api);
  return step.select
    ? isInternalField(tool?.rows, step.pick ?? '')
    : isInternalField(tool?.output, step.path ?? '');
}
