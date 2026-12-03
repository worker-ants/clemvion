import { evaluateWarnings } from '@workflow/node-summary';
import {
  parallelNodeConfigSchema,
  parallelNodeMetadata,
  validateParallelConfig,
} from './parallel.schema';
import { evaluateMetadataBlockingErrors } from '../../core/metadata-validation';

describe('Parallel node', () => {
  it('스키마 기본값: branchCount=2, maxConcurrency=0, waitAll=true, errorPolicy=stop', () => {
    const parsed = parallelNodeConfigSchema.parse({});
    expect(parsed.branchCount).toBe(2);
    expect(parsed.maxConcurrency).toBe(0);
    expect(parsed.waitAll).toBe(true);
    // W-7
    expect(parsed.errorPolicy).toBe('stop');
  });

  it('스키마: 명시적으로 값을 전달하면 그대로 유지 (zod 단계는 boolean 만 검증 — waitAll=false 는 validateParallelConfig 에서 reject. 결정 K-5: 옛 워크플로우 마이그레이션 호환성 위해 zod 는 그대로)', () => {
    const parsed = parallelNodeConfigSchema.parse({
      branchCount: 4,
      maxConcurrency: 2,
      waitAll: false,
      errorPolicy: 'continue',
    });
    expect(parsed.branchCount).toBe(4);
    expect(parsed.maxConcurrency).toBe(2);
    expect(parsed.waitAll).toBe(false);
    expect(parsed.errorPolicy).toBe('continue');
  });

  it('스키마: errorPolicy 가 enum 외 값이면 reject (W-7)', () => {
    expect(() =>
      parallelNodeConfigSchema.parse({ errorPolicy: 'silly' }),
    ).toThrow();
  });

  it('메타데이터: type=parallel, category=logic', () => {
    expect(parallelNodeMetadata.type).toBe('parallel');
    expect(parallelNodeMetadata.category).toBe('logic');
  });

  describe('warningRules', () => {
    const firedIds = (config: unknown) =>
      evaluateWarnings(
        config as Record<string, unknown>,
        parallelNodeMetadata.warningRules,
      ).map((w) => w.id);

    it('parallel:branch-count-out-of-range — fires for branchCount=1', () => {
      expect(firedIds({ branchCount: 1 })).toContain(
        'parallel:branch-count-out-of-range',
      );
    });

    it('parallel:branch-count-out-of-range — fires for branchCount=17', () => {
      expect(firedIds({ branchCount: 17 })).toContain(
        'parallel:branch-count-out-of-range',
      );
    });

    it('parallel:branch-count-out-of-range — does NOT fire for in-range', () => {
      expect(firedIds({ branchCount: 4 })).not.toContain(
        'parallel:branch-count-out-of-range',
      );
    });

    // 범위 검사는 이 규칙 한 곳에만 있으므로 advisory 로 낮추면 handler.validate
    // 가 범위 밖 값을 통과시킨다. 기본(blocking) 심각도를 지킨다.
    // REQ-PARALLEL-019: 정수가 아닌 branchCount 도 캔버스 배지로 보인다.
    it('parallel:branch-count-not-integer — fires for branchCount=2.5', () => {
      expect(firedIds({ branchCount: 2.5 })).toEqual([
        'parallel:branch-count-not-integer',
      ]);
    });

    it('parallel:branch-count-not-integer — does NOT fire for an integer or a missing value', () => {
      expect(firedIds({ branchCount: 4 })).toEqual([]);
      expect(firedIds({})).toEqual([]);
    });

    it('parallel:branch-count-not-integer — 문구는 스펙 문구이고 심각도는 blocking 이다', () => {
      const rule = parallelNodeMetadata.warningRules?.find(
        (r) => r.id === 'parallel:branch-count-not-integer',
      );
      expect(rule?.message).toBe('branchCount must be an integer.');
      expect(rule?.severity ?? 'blocking').toBe('blocking');
    });

    it('parallel:branch-count-out-of-range — 문구는 스펙 문구이고 심각도는 blocking 이다', () => {
      const rule = parallelNodeMetadata.warningRules?.find(
        (r) => r.id === 'parallel:branch-count-out-of-range',
      );
      expect(rule?.message).toBe(
        'branchCount must be a value between 2 and 16.',
      );
      expect(rule?.severity ?? 'blocking').toBe('blocking');
    });
  });

  describe('validateParallelConfig (imperative)', () => {
    it('returns [] for a valid config', () => {
      expect(
        validateParallelConfig({
          branchCount: 4,
          maxConcurrency: 2,
          waitAll: true,
        }),
      ).toEqual([]);
    });

    it('rejects a branchCount that is not a finite number', () => {
      expect(validateParallelConfig({ branchCount: 'abc' })).toEqual([
        'branchCount must be a number.',
      ]);
      expect(validateParallelConfig({ branchCount: Number.NaN })).toEqual([
        'branchCount must be a number.',
      ]);
    });

    it('branchCount 정수 검사는 경고 규칙 몫이라 정수가 아닌 숫자는 여기서 거부하지 않는다', () => {
      expect(validateParallelConfig({ branchCount: 2.5 })).toEqual([]);
    });

    it('branchCount 범위는 경고 규칙 몫이라 정수인 범위 밖 값은 여기서 거부하지 않는다', () => {
      expect(validateParallelConfig({ branchCount: 1 })).toEqual([]);
      expect(validateParallelConfig({ branchCount: 17 })).toEqual([]);
    });

    it('rejects maxConcurrency=-1', () => {
      expect(
        validateParallelConfig({ branchCount: 4, maxConcurrency: -1 }),
      ).toContain(
        'maxConcurrency must be a value between 0 and 16 (0 = unlimited).',
      );
    });

    it('rejects waitAll being a non-boolean', () => {
      expect(
        validateParallelConfig({ branchCount: 4, waitAll: 'yes' }),
      ).toContain('waitAll must be a boolean.');
    });

    it('rejects errorPolicy 외 값 (W-7 + §5 cancel-others-on-fail)', () => {
      expect(
        validateParallelConfig({ branchCount: 2, errorPolicy: 'panic' }),
      ).toContain(
        "errorPolicy must be 'stop', 'continue', or 'cancel-others-on-fail'.",
      );
    });

    it('errorPolicy=stop / continue / cancel-others-on-fail 는 통과', () => {
      expect(
        validateParallelConfig({ branchCount: 2, errorPolicy: 'stop' }),
      ).toEqual([]);
      expect(
        validateParallelConfig({ branchCount: 2, errorPolicy: 'continue' }),
      ).toEqual([]);
      expect(
        validateParallelConfig({
          branchCount: 2,
          errorPolicy: 'cancel-others-on-fail',
        }),
      ).toEqual([]);
    });

    it('rejects waitAll=false (결정 K, 2026-05-30 — spec out)', () => {
      expect(
        validateParallelConfig({ branchCount: 2, waitAll: false }),
      ).toContain(
        'waitAll=false is not supported. Use waitAll=true (default) or the Background node for fire-and-forget semantics.',
      );
    });

    it('waitAll=true / 미지정 (default) 는 통과 (결정 K)', () => {
      expect(validateParallelConfig({ branchCount: 2, waitAll: true })).toEqual(
        [],
      );
      expect(validateParallelConfig({ branchCount: 2 })).toEqual([]);
    });
  });

  describe('evaluateMetadataBlockingErrors integration (parallel)', () => {
    it('returns [] for the schema default config', () => {
      expect(
        evaluateMetadataBlockingErrors(
          parallelNodeMetadata,
          parallelNodeConfigSchema.parse({}),
        ),
      ).toEqual([]);
    });

    it('branchCount=1 의 범위 문구는 정확히 한 번 나온다', () => {
      const errors = evaluateMetadataBlockingErrors(parallelNodeMetadata, {
        branchCount: 1,
      });
      expect(errors).toEqual(['branchCount must be a value between 2 and 16.']);
    });
  });

  describe('graphWarningRules (parallel-p2 결정 D + E + I)', () => {
    type GraphNode = {
      id: string;
      type: string;
      label?: string;
      config?: Record<string, unknown>;
    };
    // parallelNodeMetadata.graphWarningRules 는 shared package 의 순수 rule 로,
    // ReactFlow 명명 (source/sourceHandle/target) 의 GraphRuleEdge 를 읽는다.
    type GraphEdge = {
      id: string;
      source: string;
      target: string;
      sourceHandle: string;
    };
    const mkN = (n: GraphNode) =>
      n as unknown as Parameters<
        NonNullable<
          typeof parallelNodeMetadata.graphWarningRules
        >[number]['evaluate']
      >[0];
    const mkG = (nodes: GraphNode[], edges: GraphEdge[]) => ({
      nodes: nodes as unknown as readonly Parameters<
        NonNullable<
          typeof parallelNodeMetadata.graphWarningRules
        >[number]['evaluate']
      >[1]['nodes'][number][],
      edges: edges as unknown as readonly Parameters<
        NonNullable<
          typeof parallelNodeMetadata.graphWarningRules
        >[number]['evaluate']
      >[1]['edges'][number][],
    });
    const rules = parallelNodeMetadata.graphWarningRules ?? [];
    const depthRule = rules.find(
      (r) => r.id === 'parallel:nested-depth-exceeded',
    )!;
    const capRule = rules.find(
      (r) => r.id === 'parallel:nested-concurrency-cap',
    )!;

    it('depth-exceeded: depth=2 (outer→inner) 는 통과', () => {
      const outer: GraphNode = { id: 'p1', type: 'parallel' };
      const inner: GraphNode = { id: 'p2', type: 'parallel' };
      const term: GraphNode = { id: 't', type: 'http' };
      const edges: GraphEdge[] = [
        {
          id: 'e1',
          source: 'p1',
          target: 'p2',
          sourceHandle: 'branch_0',
        },
        {
          id: 'e2',
          source: 'p2',
          target: 't',
          sourceHandle: 'branch_0',
        },
      ];
      expect(
        depthRule.evaluate(mkN(outer), mkG([outer, inner, term], edges)),
      ).toBeNull();
    });

    it('depth-exceeded: depth=3 (outer→inner→innermost) 는 error', () => {
      const outer: GraphNode = { id: 'p1', type: 'parallel', label: 'Outer' };
      const inner: GraphNode = { id: 'p2', type: 'parallel', label: 'Inner' };
      const innermost: GraphNode = {
        id: 'p3',
        type: 'parallel',
        label: 'Innermost',
      };
      const edges: GraphEdge[] = [
        {
          id: 'e1',
          source: 'p1',
          target: 'p2',
          sourceHandle: 'branch_0',
        },
        {
          id: 'e2',
          source: 'p2',
          target: 'p3',
          sourceHandle: 'branch_0',
        },
      ];
      const result = depthRule.evaluate(
        mkN(outer),
        mkG([outer, inner, innermost], edges),
      );
      expect(result).not.toBeNull();
      expect(result!.message).toContain('Outer');
      expect(result!.message).toContain('Inner');
      expect(result!.message).toContain('Innermost');
      expect(result!.message).toContain('depth > 2');
    });

    it('depth-exceeded: non-parallel 노드는 평가 skip', () => {
      const httpNode: GraphNode = { id: 'h', type: 'http' };
      expect(depthRule.evaluate(mkN(httpNode), mkG([httpNode], []))).toBeNull();
    });

    it('concurrency-cap: 외부 × 내부 ≤ 32 통과', () => {
      const outer: GraphNode = {
        id: 'p1',
        type: 'parallel',
        config: { branchCount: 4, maxConcurrency: 4 },
      };
      const inner: GraphNode = {
        id: 'p2',
        type: 'parallel',
        config: { branchCount: 8, maxConcurrency: 8 }, // 4 × 8 = 32
      };
      const edges: GraphEdge[] = [
        {
          id: 'e1',
          source: 'p1',
          target: 'p2',
          sourceHandle: 'branch_0',
        },
      ];
      expect(
        capRule.evaluate(mkN(outer), mkG([outer, inner], edges)),
      ).toBeNull();
    });

    it('concurrency-cap: 외부 × 내부 > 32 면 warning', () => {
      const outer: GraphNode = {
        id: 'p1',
        type: 'parallel',
        label: 'Outer',
        config: { branchCount: 8, maxConcurrency: 8 },
      };
      const inner: GraphNode = {
        id: 'p2',
        type: 'parallel',
        label: 'Inner',
        config: { branchCount: 8, maxConcurrency: 8 }, // 8 × 8 = 64 > 32
      };
      const edges: GraphEdge[] = [
        {
          id: 'e1',
          source: 'p1',
          target: 'p2',
          sourceHandle: 'branch_0',
        },
      ];
      const result = capRule.evaluate(mkN(outer), mkG([outer, inner], edges));
      expect(result).not.toBeNull();
      expect(result!.message).toMatch(/64/);
      expect(result!.message).toMatch(/cap=32/);
      expect(result!.message).toContain('Outer');
      expect(result!.message).toContain('Inner');
    });

    it('concurrency-cap: maxConcurrency=0 일 때 branchCount 를 effective 로 사용', () => {
      const outer: GraphNode = {
        id: 'p1',
        type: 'parallel',
        config: { branchCount: 16, maxConcurrency: 0 }, // effective = 16
      };
      const inner: GraphNode = {
        id: 'p2',
        type: 'parallel',
        config: { branchCount: 4, maxConcurrency: 0 }, // effective = 4. 16 × 4 = 64
      };
      const edges: GraphEdge[] = [
        {
          id: 'e1',
          source: 'p1',
          target: 'p2',
          sourceHandle: 'branch_0',
        },
      ];
      expect(
        capRule.evaluate(mkN(outer), mkG([outer, inner], edges)),
      ).not.toBeNull();
    });
  });
});
