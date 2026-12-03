import { ParallelHandler } from './parallel.handler';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';

describe('ParallelHandler', () => {
  describe('handler.validate', () => {
    const handler = new ParallelHandler();

    it('branchCount: 2~16 범위 내는 valid', () => {
      expect(handler.validate({ branchCount: 2 }).valid).toBe(true);
      expect(handler.validate({ branchCount: 16 }).valid).toBe(true);
      expect(handler.validate({ branchCount: 8 }).valid).toBe(true);
    });

    it('branchCount: 1 이하 또는 17 이상은 invalid', () => {
      expect(handler.validate({ branchCount: 1 }).valid).toBe(false);
      expect(handler.validate({ branchCount: 17 }).valid).toBe(false);
    });

    // [CLE-NODE-PARALLEL-CONFIG](CLE-NODE-PARALLEL-CONFIG) 「에러」 — 범위 · 정수 문구는
    // 경고 규칙에서만 나오고 숫자가 아닌 값은 validateConfig 가 맡는다. 어느 쪽이든
    // handler.validate 는 거부한다.
    it.each([
      [1, ['branchCount must be a value between 2 and 16.']],
      [17, ['branchCount must be a value between 2 and 16.']],
      [2.5, ['branchCount must be an integer.']],
      ['abc', ['branchCount must be a number.']],
    ])(
      'branchCount=%p 는 handler.validate 가 정확히 그 문구 하나로 거부한다',
      (branchCount, expected) => {
        const result = handler.validate({ branchCount });
        expect(result.valid).toBe(false);
        expect(result.errors).toEqual(expected);
      },
    );

    it('maxConcurrency: 0~16 범위 내는 valid (0=제한 없음)', () => {
      expect(
        handler.validate({ branchCount: 4, maxConcurrency: 0 }).valid,
      ).toBe(true);
      expect(
        handler.validate({ branchCount: 4, maxConcurrency: 1 }).valid,
      ).toBe(true);
      expect(
        handler.validate({ branchCount: 4, maxConcurrency: 16 }).valid,
      ).toBe(true);
    });

    it('maxConcurrency: 음수·17 이상·정수 아님은 invalid', () => {
      expect(
        handler.validate({ branchCount: 4, maxConcurrency: -1 }).valid,
      ).toBe(false);
      expect(
        handler.validate({ branchCount: 4, maxConcurrency: 17 }).valid,
      ).toBe(false);
      expect(
        handler.validate({ branchCount: 4, maxConcurrency: 2.5 }).valid,
      ).toBe(false);
    });

    it('maxConcurrency: undefined이면 검증 스킵 (스키마 default 적용 대상)', () => {
      expect(handler.validate({ branchCount: 4 }).valid).toBe(true);
    });

    it('waitAll=true 만 valid, false 와 non-boolean 모두 invalid (결정 K)', () => {
      expect(handler.validate({ branchCount: 4, waitAll: true }).valid).toBe(
        true,
      );
      // 결정 K (2026-05-30): waitAll=false 지원 spec out
      expect(handler.validate({ branchCount: 4, waitAll: false }).valid).toBe(
        false,
      );
      expect(
        handler.validate({
          branchCount: 4,
          waitAll: 'yes',
        }).valid,
      ).toBe(false);
    });
  });

  describe('handler.execute', () => {
    const handler = new ParallelHandler();
    const ctx = {
      executionId: 'exec-1',
      workflowId: 'wf-1',
      variables: {},
      nodeOutputCache: {},
      structuredOutputCache: {},
      engineResolvedConfigCache: {},
      conversationThread: createEmptyConversationThread(),
      recursionDepth: 0,
    };

    it('branchCount만큼 branch_N 포트를 모두 활성화 + output: null (Principle 9 컨테이너 컨트랙트)', async () => {
      const result = await handler.execute(
        { hello: 'world' },
        { branchCount: 3 },
        ctx,
      );
      // CONVENTIONS Principle 9: 컨테이너 핸들러는 시작 시점에 `output: null`
      // 을 반환하고, 엔진이 완료 시점에 `{ branches: [...] }` 로 오버라이트한다
      // (loop/foreach/map 과 동일 패턴).
      expect(result.output).toBeNull();
      expect(result.port).toEqual(['branch_0', 'branch_1', 'branch_2']);
    });

    it('config 에 maxConcurrency/waitAll 정규화 값을 포함', async () => {
      const result = await handler.execute(
        {},
        { branchCount: 4, maxConcurrency: 2, waitAll: true },
        ctx,
      );
      expect(result.config).toEqual({
        branchCount: 4,
        maxConcurrency: 2,
        waitAll: true,
      });
    });

    it('branchCount 누락 시 기본 2', async () => {
      const result = await handler.execute({ x: 1 }, {}, ctx);
      expect(result.port).toEqual(['branch_0', 'branch_1']);
    });

    it('16 초과 값은 16으로 클램프', async () => {
      const result = await handler.execute({}, { branchCount: 100 }, ctx);
      expect(Array.isArray(result.port) ? result.port.length : 0).toBe(16);
    });

    it('maxConcurrency 음수·초과 값은 raw 그대로 echo (clamping 은 engine 내부)', async () => {
      // CONVENTIONS Principle 7 — config echoes the raw user input. The 0..16
      // clamping policy is an engine-side branch-count concern; observable
      // clamping is via `result.port.length` (always 2..16) rather than the
      // echoed config field.
      const result = await handler.execute(
        {},
        { branchCount: 4, maxConcurrency: 100 },
        ctx,
      );
      expect(result.config.maxConcurrency).toBe(100);
      const result2 = await handler.execute(
        {},
        { branchCount: 4, maxConcurrency: -3 },
        ctx,
      );
      expect(result2.config.maxConcurrency).toBe(-3);
    });

    // CONVENTIONS Principle 7 — config 에코 키는 `toEqual` 이 undefined 값 키를
    // 무시하므로 `toHaveProperty` · `toStrictEqual` 로 본다.
    it('errorPolicy 를 config 에 에코한다', async () => {
      const result = await handler.execute(
        {},
        { branchCount: 3, errorPolicy: 'continue' },
        ctx,
      );
      expect(result.config).toHaveProperty('errorPolicy', 'continue');
      expect(result.config).toStrictEqual({
        branchCount: 3,
        maxConcurrency: undefined,
        waitAll: undefined,
        errorPolicy: 'continue',
      });
    });

    it('context.rawConfig 가 있으면 평가된 config 대신 raw 값을 에코하고 포트는 평가값으로 정한다', async () => {
      const result = await handler.execute(
        {},
        {
          branchCount: 3,
          maxConcurrency: 2,
          waitAll: true,
          errorPolicy: 'cancel-others-on-fail',
        },
        {
          ...ctx,
          rawConfig: Object.freeze({
            branchCount: '{{ $var.branches }}',
            maxConcurrency: '{{ $var.limit }}',
            waitAll: true,
            errorPolicy: '{{ $var.policy }}',
          }),
        },
      );
      expect(result.config).toStrictEqual({
        branchCount: '{{ $var.branches }}',
        maxConcurrency: '{{ $var.limit }}',
        waitAll: true,
        errorPolicy: '{{ $var.policy }}',
      });
      expect(result.port).toEqual(['branch_0', 'branch_1', 'branch_2']);
    });
  });
});
