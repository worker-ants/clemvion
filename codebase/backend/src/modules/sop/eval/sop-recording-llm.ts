/**
 * 기록용 LLM 포트. 실제 모델을 부르는 포트를 감싸 응답을 시나리오 · 호출 키별로 쌓는다.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「기록 형식」 · 「재기록 절차」.
 *
 * 키는 {@link ReplaySopLlm} 과 같은 `sopCallKeyFor` 로 만들어 기록과 재생이 어긋나지 않는다. 기록 파일을
 * 쓰는 일(머리 필드 · 판정 결과 · 통과했을 때만 쓰기)은 `eval:sop --record` 하네스가 한다.
 * 제공자 에러는 기록하지 않고 그대로 던진다.
 */
import type {
  SopClassifyRequest,
  SopClassifyResult,
  SopComposeRequest,
  SopComposeResult,
  SopExtractRequest,
  SopExtractResult,
  SopJudgeRequest,
  SopJudgeResult,
  SopLlmPort,
  SopLlmResponse,
  SopLlmScope,
} from '../runner/sop-runner.ports';
import {
  sopCallKeyFor,
  type SopLlmOp,
  type SopLlmRequestOf,
} from './sop-call-key';
import {
  sopPromptName,
  type SopGoldenCalls,
  type SopGoldenRecord,
} from './sop-golden-recording';

export class RecordingSopLlm implements SopLlmPort {
  /** 시나리오 id → 호출 키 → 응답 목록 */
  readonly calls: SopGoldenCalls = {};
  /** 프롬프트 이름 → `이름@버전:해시`. 기록 파일 머리의 `prompts` 다. */
  readonly prompts: Record<string, string> = {};
  private scenarioId: string | null = null;

  constructor(private readonly inner: SopLlmPort) {}

  /** 다음 호출부터 이 시나리오의 기록으로 쌓는다. 같은 id 로 다시 시작하면 그 시나리오 기록을 비운다. */
  beginScenario(scenarioId: string): void {
    this.scenarioId = scenarioId;
    this.calls[scenarioId] = {};
  }

  classify(
    request: SopClassifyRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopClassifyResult>> {
    return this.record('classify', request, () =>
      this.inner.classify(request, scope),
    );
  }

  extract(
    request: SopExtractRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopExtractResult>> {
    return this.record('extract', request, () =>
      this.inner.extract(request, scope),
    );
  }

  judge(
    request: SopJudgeRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopJudgeResult>> {
    return this.record('judge', request, () =>
      this.inner.judge(request, scope),
    );
  }

  compose(
    request: SopComposeRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopComposeResult>> {
    return this.record('compose', request, () =>
      this.inner.compose(request, scope),
    );
  }

  private async record<Op extends SopLlmOp, T>(
    op: Op,
    request: SopLlmRequestOf<Op>,
    call: () => Promise<SopLlmResponse<T>>,
  ): Promise<SopLlmResponse<T>> {
    const scenarioId = this.scenarioId;
    if (scenarioId === null) {
      throw new Error(
        'RecordingSopLlm: 시나리오를 시작하지 않았다(beginScenario 를 먼저 부른다)',
      );
    }
    const { key, prompt } = sopCallKeyFor(op, request);
    const response = await call();
    const { callIndex: _callIndex, ...meta } = response.meta;
    const record = {
      op,
      result: structuredClone(response.result),
      meta: structuredClone(meta),
    } as SopGoldenRecord;
    const byKey = this.calls[scenarioId];
    (byKey[key] ??= []).push(record);
    this.prompts[sopPromptName(prompt.version)] =
      `${prompt.version}:${prompt.hash}`;
    return response;
  }
}
