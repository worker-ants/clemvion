/** 도구 호출 한도 때문에 한 턴에 더 부를 수 있는 LLM 호출 수 */
const MAX_FOLLOW_UP_CALLS = 2;

/**
 * 도구 호출 한도(`maxToolCalls`)에 닿은 뒤 LLM 을 더 부르는 횟수를 센다.
 * 한 턴의 도구 반복마다 하나씩 만든다. 규칙의 정본: NERV `CLE-NODE-AGENT-EXEC` 「단일 턴」 9단계 h.
 */
export class ToolLimitFollowUp {
  private calls = 0;

  constructor(private readonly maxToolCalls: number) {}

  /**
   * 한도를 다 쓴 뒤의 추가 호출을 시작했다. 이때부터 비조건 도구의 새 결과가 나올 수 없으므로 조건
   * 도구가 섞여 있어도 더 보류하지 않는다
   */
  get started(): boolean {
    return this.calls > 0;
  }

  /** 더 부를 횟수를 다 썼다. LLM 이 도구를 또 골랐어도 도구 반복을 끝낸다 */
  get exhausted(): boolean {
    return this.calls >= MAX_FOLLOW_UP_CALLS;
  }

  /**
   * 이번 도구 결과를 넘기며 부를 LLM 호출의 `toolChoice` 를 정한다.
   *
   * @param usedBefore 이번 묶음을 실행하기 전까지 쓴 도구 호출 수. 한도를 이번 묶음에서 채웠으면
   *   다음 호출은 평소의 후속 호출이므로 세지 않는다
   */
  next(usedBefore: number): { toolChoice?: 'none' } {
    if (usedBefore < this.maxToolCalls) return {};
    this.calls++;
    return this.exhausted ? { toolChoice: 'none' } : {};
  }
}
