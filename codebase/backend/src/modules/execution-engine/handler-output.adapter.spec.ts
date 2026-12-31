import { deepRedactSecrets } from '../../shared/utils/sanitize-error-message';
import {
  adaptHandlerReturn,
  resolveExecutionOutputValue,
  resolveNodeResultValue,
  toDownstreamValue,
  toEngineFlatShape,
  wrapBareAsNodeHandlerOutput,
  storedOutputAsStructured,
  withoutSelectedPort,
  defaultOutputCaches,
  toRoutedFlatOutput,
} from './handler-output.adapter';
import {
  NodeHandler,
  ValidationResult,
  ExecutionContext,
} from '../../nodes/core/node-handler.interface';

// INFO #2 / D-1 — 컴파일 차단 회귀 테스트.
// `NodeHandler.execute` 의 반환 타입이 strict `Promise<NodeHandlerOutput>` 임을
// 컴파일 시점에 검증한다. 향후 인터페이스가 다시 `| Promise<unknown>` 으로
// 느슨해지면 `@ts-expect-error` 가 사라져 컴파일 에러가 발생하므로, 본 회귀가
// drift 차단 1차 방어선으로 동작한다.
//
// 본 클래스는 의도적으로 비-canonical shape (`output` 누락) 을 반환한다.
// `NodeHandler` 인터페이스가 strict 인 한 `@ts-expect-error` 마커가 유효해야 한다.
class _BadReturnShapeHandler implements NodeHandler {
  validate(_config: Record<string, unknown>): ValidationResult {
    return { valid: true, errors: [] };
  }

  // @ts-expect-error — 의도적인 비-canonical 반환. NodeHandler.execute 가
  // `Promise<NodeHandlerOutput>` 으로 narrowing 된 후엔 `output` 누락이
  // 컴파일 에러로 차단되어야 한다.
  async execute(
    _input: unknown,
    _config: Record<string, unknown>,
    _context: ExecutionContext,
  ): Promise<{ processed: boolean }> {
    return { processed: true };
  }
}

describe('adaptHandlerReturn', () => {
  describe('canonical NodeHandlerOutput shape', () => {
    it('preserves config/output/meta/port/status as-is', () => {
      const raw = {
        config: { url: 'https://x' },
        output: { response: 'ok' },
        meta: { durationMs: 10 },
        port: 'success',
        status: 'ended',
      };
      expect(adaptHandlerReturn(raw)).toEqual(raw);
    });

    it('defaults config to {} when null/undefined', () => {
      expect(adaptHandlerReturn({ config: null, output: 1 })).toEqual({
        config: {},
        output: 1,
      });
    });

    it('drops undefined control fields', () => {
      const result = adaptHandlerReturn({
        config: {},
        output: 0,
        meta: undefined,
        port: undefined,
        status: undefined,
      });
      expect(result).toEqual({ config: {}, output: 0 });
    });

    it('preserves _resumeState when handler emits canonical shape', () => {
      const resumeState = { messages: [], turnCount: 3 };
      const result = adaptHandlerReturn({
        config: {},
        output: { messages: [] },
        status: 'waiting_for_input',
        _resumeState: resumeState,
      });
      expect(result._resumeState).toBe(resumeState);
    });

    it('preserves _retryState when handler emits canonical shape (spec §4.2.1)', () => {
      const retryState = { messages: [], turnCount: 3, expiresAt: 'iso' };
      const result = adaptHandlerReturn({
        config: {},
        output: { result: {}, error: { code: 'LLM_RATE_LIMIT' } },
        status: 'ended',
        port: 'error',
        _retryState: retryState,
      });
      expect(result._retryState).toBe(retryState);
    });

    /**
     * **이 표면은 더 이상 마스킹하지 않는다** (2026-08-24, C2 (a)).
     *
     * 종전 이 자리의 테스트들은 `adaptHandlerReturn` 이 `config` 를 마스킹함을 단언했다
     * (`****4321` 형태). **의도적으로 뒤집는다** — 그 마스킹이 표현식까지 덮어
     * `migrate-node-output-refs.ts` 가 사용자를 이주시킨 `$node["X"].config.<field>` 참조가
     * 리터럴 `****abcd` 를 읽고 있었다. 가시성 저하가 아니라 **기능 오염**이다.
     *
     * 종전 테스트의 대조군 주석이 이미 그 위험을 알고 있었다 — *"이 표면은 그 값을 DB·WS·
     * 표현식으로 내보내므로 **과잉 마스킹이 곧 기능 회귀**다."* 그 문장이 옳았고, 이 변경이
     * 그 나머지 절반을 집행한다.
     *
     * **egress 는 그대로다** — WS `maskWireEnvelope` · REST `redactStoredDataForResponse`
     * 가 각자 마스킹하고, 그 키 축이 `DEFAULT_SENSITIVE_KEYS` 를 포함한다
     * (`mask-sensitive-fields.util.spec.ts` 의 포함관계 캐너리). 아래 캐너리들이
     * **어댑터는 원문 · 두 출구는 마스킹** 을 각각 고정한다.
     */
    it.each([
      ['csrf_token'],
      ['authToken'],
      ['sessionToken'],
      ['idToken'],
      ['apiKey'],
    ])(
      '[캐너리] echoed config 의 `%s` 를 **원문 그대로** 둔다 (표현식이 읽는 값)',
      (key) => {
        const raw = 'AAAABBBB4321';
        const out = adaptHandlerReturn({
          config: { [key]: raw, endpoint: 'https://api.example.com' },
          output: {},
        });
        const cfg = out.config as Record<string, unknown>;
        expect(cfg[key]).toBe(raw);
        expect(cfg.endpoint).toBe('https://api.example.com');
      },
    );

    it('[캐너리] 중첩 config 도 원문 — 어댑터는 어느 깊이에서도 손대지 않는다', () => {
      const result = adaptHandlerReturn({
        config: {
          model: 'gpt-4',
          apiKey: 'sk-secret-1234567890',
          headers: {
            Authorization: 'Bearer xyz-token-abcdef',
            'x-trace-id': 'trace-1',
          },
          nested: { password: 'p@ssw0rd', other: 'public' },
        },
        output: { ok: true },
      });
      const cfg = result.config;
      expect(cfg.model).toBe('gpt-4');
      expect(cfg.apiKey).toBe('sk-secret-1234567890');
      const headers = cfg.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer xyz-token-abcdef');
      expect(headers['x-trace-id']).toBe('trace-1');
      const nested = cfg.nested as Record<string, string>;
      expect(nested.password).toBe('p@ssw0rd');
      expect(nested.other).toBe('public');
    });

    /**
     * **aliasing 이 바뀌었다 — 이제 핸들러 원본 객체가 그대로 전달된다** (`10_53_52` testing INFO 9).
     *
     * 종전 `maskSensitiveFields` 는 매 레벨 새 객체를 만들어 **암묵적 deep-clone** 역할을
     * 겸했다. 걷어내면서 그 부수 효과도 사라졌으므로, 이제 `adaptHandlerReturn` 은 핸들러가
     * 준 객체를 **참조로** 넘긴다.
     *
     * **동작 변화를 숨기지 않고 고정한다** — 핸들러가 반환 후 자기 config 를 변형하면 그것이
     * 저장·emit 값에 보인다. 오늘의 핸들러는 그러지 않지만, 이 캐너리가 없으면 나중에 누가
     * 그렇게 했을 때 원인을 찾기 어렵다.
     */
    it('[캐너리] config 는 clone 되지 않고 참조로 전달된다 (마스킹 제거의 부수 효과)', () => {
      const rawConfig = {
        endpoint: 'https://api.example.com',
        nested: { a: 1 },
      };
      const out = adaptHandlerReturn({ config: rawConfig, output: {} });
      expect(out.config).toBe(rawConfig);
      expect(out.config.nested).toBe(rawConfig.nested);
    });

    /**
     * **egress 대조군** — 어댑터가 원문을 두더라도 **나가는 자리에서는 가려진다**.
     * 이게 이 PR 의 안전 주장이므로 같은 파일에서 함께 못박는다: 위 캐너리만 있으면
     * *"마스킹을 없앴다"* 로만 읽힌다.
     */
    it('[캐너리] 어댑터가 남긴 원문을 egress 마스커가 가린다 (안전 주장)', () => {
      const adapted = adaptHandlerReturn({
        config: {
          apiKey: 'sk-secret-1234567890',
          endpoint: 'https://api.example.com',
        },
        output: {},
      });
      const atEgress = deepRedactSecrets(adapted.config) as Record<
        string,
        unknown
      >;
      expect(String(atEgress.apiKey)).not.toContain('1234567890');
      // 대조군 — 민감하지 않은 값은 egress 에서도 그대로다.
      expect(atEgress.endpoint).toBe('https://api.example.com');
    });

    /**
     * 종전엔 비-문자열 자격증명 값도 `****` 로 눌렀다. **이제 원문이다** — 어댑터는
     * 어떤 타입도 손대지 않는다(위 캐너리와 같은 이유). egress 는 여전히 가린다:
     * 아래 대조군이 같은 값에 `deepRedactSecrets` 를 걸어 그 사실을 함께 못박는다.
     */
    it('[캐너리] 비-문자열 자격증명 값도 어댑터는 원문으로 둔다', () => {
      const tokenObj = { complex: 'object' };
      const result = adaptHandlerReturn({
        config: { token: tokenObj, secret: 12345 },
        output: {},
      });
      const cfg = result.config;
      expect(cfg.token).toEqual(tokenObj);
      expect(cfg.secret).toBe(12345);

      // egress 대조군 — 나가는 자리에서는 둘 다 가려진다.
      const atEgress = deepRedactSecrets(cfg) as Record<string, unknown>;
      expect(atEgress.token).not.toEqual(tokenObj);
      expect(atEgress.secret).not.toBe(12345);
    });
  });

  // INFO #2 — strict regardless of NODE_ENV. lenient fallback removed; any
  // non-canonical return throws. Tests that used to be guarded by
  // `NODE_ENV=production` now run unconditionally.
  describe('strict throw on non-canonical return', () => {
    it('throws on a bare object', () => {
      expect(() => adaptHandlerReturn({ foo: 1 })).toThrow(
        /NodeHandlerOutput contract/,
      );
    });

    it('throws on null', () => {
      expect(() => adaptHandlerReturn(null)).toThrow(/contract/);
    });

    it('throws on undefined', () => {
      expect(() => adaptHandlerReturn(undefined)).toThrow(/contract/);
    });

    it('throws on a primitive', () => {
      expect(() => adaptHandlerReturn(42)).toThrow(/contract/);
    });

    it('throws on an array', () => {
      expect(() => adaptHandlerReturn([1, 2])).toThrow(/contract/);
    });

    it('throws on legacy port-selector shape', () => {
      expect(() => adaptHandlerReturn({ port: 'x', data: { y: 1 } })).toThrow(
        /contract/,
      );
    });

    it('throws on legacy bare waiting shape (status without config/output)', () => {
      expect(() =>
        adaptHandlerReturn({
          type: 'ai_conversation',
          status: 'waiting_for_input',
          _resumeState: { messages: [] },
        }),
      ).toThrow(/contract/);
    });

    it('passes canonical shape through (regression for production-strict path)', () => {
      const raw = {
        config: { url: 'https://x' },
        output: { response: 'ok' },
        port: 'success',
      };
      expect(adaptHandlerReturn(raw)).toEqual(raw);
    });

    it('passes conversation waiting canonical shape (ai_agent / info_extractor)', () => {
      const aiAgentWaiting = {
        config: { mode: 'multi_turn', maxTurns: 0, maxToolCalls: 100 },
        output: {
          messages: [{ role: 'system', content: 'You are helpful' }],
          message: '',
          turnCount: 0,
          maxTurns: 0,
        },
        meta: { interactionType: 'ai_conversation' },
        status: 'waiting_for_input',
        _resumeState: { messages: [], turnCount: 0 },
      };
      expect(() => adaptHandlerReturn(aiAgentWaiting)).not.toThrow();

      const ieWaiting = {
        config: { schema: [], mode: 'multi_turn', maxCollectionRetries: 3 },
        output: {
          messages: [],
          message: '주문번호를 알려주세요',
          turnCount: 1,
          maxTurns: 5,
          partial: {
            extracted: {},
            missingFields: ['orderNumber'],
            collectionRetryCount: 0,
          },
        },
        meta: { interactionType: 'ai_conversation' },
        status: 'waiting_for_input',
        _resumeState: { partialResult: {}, turnCount: 1 },
      };
      const adapted = adaptHandlerReturn(ieWaiting);
      expect(adapted.status).toBe('waiting_for_input');
      expect(adapted._resumeState).toEqual({ partialResult: {}, turnCount: 1 });
    });

    it('truncates long bare shapes in the error preview', () => {
      const big = { a: 'x'.repeat(1000) };
      expect(() => adaptHandlerReturn(big)).toThrow(/got \{[^]{1,220}/);
    });

    it('handles unserialisable values gracefully in the error message', () => {
      const circular: Record<string, unknown> = { self: null };
      circular.self = circular;
      expect(() => adaptHandlerReturn(circular)).toThrow(/contract/);
    });
  });

  describe('wrapBareAsNodeHandlerOutput (exported test helper)', () => {
    it('wraps bare objects', () => {
      expect(wrapBareAsNodeHandlerOutput({ a: 1 })).toEqual({
        config: {},
        output: { a: 1 },
      });
    });

    it('lifts status / port / _resumeState from bare objects', () => {
      const state = { turn: 1 };
      const adapted = wrapBareAsNodeHandlerOutput({
        status: 'waiting_for_input',
        port: 'out',
        _resumeState: state,
        rest: true,
      });
      expect(adapted.status).toBe('waiting_for_input');
      expect(adapted.port).toBe('out');
      expect(adapted._resumeState).toBe(state);
    });

    it('handles null / undefined / primitive / array', () => {
      expect(wrapBareAsNodeHandlerOutput(null)).toEqual({
        config: {},
        output: null,
      });
      expect(wrapBareAsNodeHandlerOutput(undefined)).toEqual({
        config: {},
        output: undefined,
      });
      expect(wrapBareAsNodeHandlerOutput(42)).toEqual({
        config: {},
        output: 42,
      });
      expect(wrapBareAsNodeHandlerOutput([1, 2])).toEqual({
        config: {},
        output: [1, 2],
      });
    });

    it('ignores non-object _resumeState', () => {
      const adapted = wrapBareAsNodeHandlerOutput({
        any: 1,
        _resumeState: 'bad',
      });
      expect(adapted._resumeState).toBeUndefined();
    });

    it('ignores _resumeState arrays (arrays are never resume state)', () => {
      const adapted = wrapBareAsNodeHandlerOutput({
        any: 1,
        _resumeState: [1, 2],
      });
      expect(adapted._resumeState).toBeUndefined();
    });
  });
});

describe('toEngineFlatShape', () => {
  it('returns the raw output for successful object results without control fields', () => {
    const flat = toEngineFlatShape({
      config: {},
      output: { rows: [1, 2] },
    });
    expect(flat).toEqual({ rows: [1, 2] });
  });

  it('surfaces status on object outputs so the blocking check still fires', () => {
    const flat = toEngineFlatShape({
      config: {},
      output: { items: [] },
      status: 'waiting_for_input',
    });
    expect((flat as Record<string, unknown>).status).toBe('waiting_for_input');
  });

  // meta 는 봉투에 실리지 않는다. 그래서 meta 만으로는 감싸지 않고 배열 · 원시값을
  // 그대로 둔다(노드 출력 규약 Principle 0 · 8, NERV Task CLE-T-T30D5S). 컨테이너만
  // 예외로 두던 옛 `ignoreMetaForWrap` 옵션은 모든 노드의 규칙이 되어 없앴다.
  it.each([
    ['array', [1, 2, 3]],
    ['string', 'result text'],
    ['number', 42],
  ])('keeps a %s output bare when only meta is present', (_label, output) => {
    const flat = toEngineFlatShape({
      config: {},
      output,
      meta: { durationMs: 3 },
    });
    expect(flat).toBe(output);
  });

  it('still wraps an array output when a control field rides with meta', () => {
    const flat = toEngineFlatShape({
      config: {},
      output: [1, 2],
      meta: { fellBackToEmpty: false },
      port: 'body',
    });
    expect(flat).toEqual({ data: [1, 2], port: 'body' });
  });

  it('does not change an object output when meta is present', () => {
    expect(
      toEngineFlatShape({
        config: {},
        output: { a: 1 },
        meta: { iterations: 2 },
      }),
    ).toEqual({ a: 1 });
  });

  it('synthesises { data, port, status } when output is a primitive with control fields', () => {
    const flat = toEngineFlatShape({
      config: {},
      output: 'result text',
      port: 'out',
      status: 'ended',
    });
    expect(flat).toEqual({
      data: 'result text',
      port: 'out',
      status: 'ended',
    });
  });

  it('carries _resumeState forward on object outputs', () => {
    const state = { turn: 1 };
    const flat = toEngineFlatShape({
      config: {},
      output: { messages: [] },
      status: 'waiting_for_input',
      _resumeState: state,
    });
    expect((flat as Record<string, unknown>)._resumeState).toBe(state);
  });

  it('carries _retryState forward on object outputs (spec §4.2.1)', () => {
    const retryState = { messages: [], turnCount: 3, expiresAt: 'iso' };
    const flat = toEngineFlatShape({
      config: {},
      output: { result: {}, error: { code: 'LLM_RATE_LIMIT' } },
      status: 'ended',
      port: 'error',
      _retryState: retryState,
    });
    expect((flat as Record<string, unknown>)._retryState).toBe(retryState);
  });

  it('carries _resumeState when output is null (config-only waiting declaration)', () => {
    const state = { turn: 0 };
    const flat = toEngineFlatShape({
      config: { fields: [] },
      output: null,
      status: 'waiting_for_input',
      _resumeState: state,
    });
    expect((flat as Record<string, unknown>)._resumeState).toBe(state);
    expect((flat as Record<string, unknown>).status).toBe('waiting_for_input');
  });

  it('carries _resumeState when output is a primitive', () => {
    const state = { turn: 2 };
    const flat = toEngineFlatShape({
      config: {},
      output: 'x',
      status: 'waiting_for_input',
      _resumeState: state,
    });
    expect((flat as Record<string, unknown>)._resumeState).toBe(state);
  });

  it('does not overwrite an existing _resumeState on the output object', () => {
    const outputState = { inner: true };
    const topState = { outer: true };
    const flat = toEngineFlatShape({
      config: {},
      output: { _resumeState: outputState, foo: 1 },
      _resumeState: topState,
    });
    expect((flat as Record<string, unknown>)._resumeState).toBe(outputState);
  });

  describe('control-field override (port/status are authoritative from handler)', () => {
    it('overrides inherited port from output object with adapted.port', () => {
      const flat = toEngineFlatShape({
        config: {},
        output: { interaction: {}, port: 'out', status: 'resumed' },
        port: 'default',
      });
      expect((flat as Record<string, unknown>).port).toBe('default');
    });

    it('overrides inherited status from output object with adapted.status', () => {
      const flat = toEngineFlatShape({
        config: {},
        output: { interaction: {}, status: 'resumed' },
        status: 'ended',
      });
      expect((flat as Record<string, unknown>).status).toBe('ended');
    });

    it('still preserves inherited port when adapted does not declare one', () => {
      const flat = toEngineFlatShape({
        config: {},
        output: { interaction: {}, port: 'out' },
      });
      expect((flat as Record<string, unknown>).port).toBe('out');
    });

    it('synthesises base.data when the handler declares a port and output has no data', () => {
      const output = { interaction: {}, port: 'out' };
      const flat = toEngineFlatShape({
        config: {},
        output,
        port: 'case_korean',
      }) as Record<string, unknown>;
      expect(flat.port).toBe('case_korean');
      expect(flat.data).toBe(output);
    });
  });
});

// 배열 · 원시값 output 이 제어 필드와 함께 오면 엔진 flat 캐시에는 `{ data, ...control }`
// 봉투로 실린다(NERV Task CLE-T-T30D5S). 사용자가 직접 돌려준 `{ data: [...] }` 객체와
// 모양이 같으므로 다운스트림 `$input` · `$node[X].output` 은 flat 값이 아니라 구조화 캐시를
// 읽는다(NERV Task CLE-T-ZJR3AF).
describe('wrapped value envelope', () => {
  it.each([
    ['array', [{ v: 1 }, { v: 2 }]],
    ['string', 'hello'],
    ['number', 42],
    ['zero', 0],
    ['boolean false', false],
  ])(
    'wraps a %s output with a port in a { data, port } envelope',
    (_label, output) => {
      const flat = toEngineFlatShape({ config: {}, output, port: 'success' });
      expect(flat).toEqual({ data: output, port: 'success' });
    },
  );

  it('wraps the output when status alone triggers wrapping', () => {
    const flat = toEngineFlatShape({
      config: {},
      output: ['a'],
      status: 'waiting_for_input',
    });
    expect(flat).toEqual({ data: ['a'], status: 'waiting_for_input' });
  });

  it('keeps a user object that happens to carry a data key as the object itself', () => {
    const output = { data: [1, 2] };
    const flat = toEngineFlatShape({ config: {}, output, port: 'success' });
    expect(flat).toEqual({ data: [1, 2], port: 'success' });
  });

  // 봉투에는 표지가 없다. flat 값만으로는 엔진 봉투와 사용자 `{ data }` 객체를 가를 수
  // 없어서 다음 노드 값은 구조화 캐시에서 읽는다(NERV Task CLE-T-ZJR3AF).
  it('wrapBareAsNodeHandlerOutput keeps an engine envelope as the output and lifts control fields', () => {
    const flat = toEngineFlatShape({
      config: {},
      output: [{ v: 1 }],
      port: 'success',
      status: 'waiting_for_input',
    });
    const derived = wrapBareAsNodeHandlerOutput(flat);
    expect(derived.output).toBe(flat);
    expect(derived.port).toBe('success');
    expect(derived.status).toBe('waiting_for_input');
    expect(derived.config).toEqual({});
  });

  it('wrapBareAsNodeHandlerOutput keeps a { data } object as the output', () => {
    const userObject = { data: [1, 2], port: 'success' };
    expect(wrapBareAsNodeHandlerOutput(userObject).output).toBe(userObject);
  });
});

// Code 가 `null` 을 돌려주거나 값을 돌려주지 않으면 output 이 null · undefined 이고 port 는
// 'success' 다. 이때 설정 에코를 펼친 객체를 만들면 `data` 키가 없어 `applyPortSelection` 이
// `_selectedPort` 를 달지 못하고 success · error 포트가 함께 열렸다. 포트 하나를 고른 null ·
// undefined 출력도 배열 · 원시값과 같은 봉투로 싣는다(NERV Task CLE-T-X3AH4F).
describe('null · undefined output 의 포트 봉투', () => {
  const codeConfig = { code: 'return null;', language: 'javascript' };

  it.each([
    ['null', null],
    ['undefined', undefined],
  ])(
    '%s output 에 포트 하나가 있으면 설정 에코 없이 봉투로 싣는다',
    (_label, output) => {
      const flat = toEngineFlatShape({
        config: codeConfig,
        output,
        port: 'success',
      }) as Record<string, unknown>;

      expect(Object.keys(flat).sort()).toEqual(['data', 'port']);
      expect(flat.data).toBe(output);
      expect(flat.port).toBe('success');
    },
  );

  // 입력 대기 노드는 output: null 에 대기 선언을 config 로 싣는다. 대기 판정 · 대기 이벤트가
  // 그 선언을 엔진 값의 최상위에서 읽으므로 설정 에코를 펼친 모양을 그대로 둔다.
  it('입력 대기 선언(status)은 설정 에코를 펼친 모양을 그대로 둔다', () => {
    const fields = [{ name: 'email' }];
    const flat = toEngineFlatShape({
      config: { fields },
      output: null,
      status: 'waiting_for_input',
    });

    expect(flat).toEqual({ fields, status: 'waiting_for_input' });
  });

  it('포트와 입력 대기 선언이 함께 있어도 설정 에코를 펼친 모양을 그대로 둔다', () => {
    const flat = toEngineFlatShape({
      config: { fields: [] },
      output: null,
      port: 'submitted',
      status: 'waiting_for_input',
    });

    expect(flat).toEqual({
      fields: [],
      port: 'submitted',
      status: 'waiting_for_input',
    });
  });

  // 재개 상태만 싣고 status 가 없는 출력도 봉투 조건에서 빠진다. 재개 경로가
  // `_resumeState` 를 엔진 값의 최상위에서 읽기 때문이다.
  it('재개 상태(_resumeState)만 있고 status 가 없어도 설정 에코를 펼친 모양을 그대로 둔다', () => {
    const resumeState = { turn: 2 };
    const flat = toEngineFlatShape({
      config: { mode: 'multi' },
      output: null,
      port: 'success',
      _resumeState: resumeState,
    });

    expect(flat).toEqual({
      mode: 'multi',
      port: 'success',
      _resumeState: resumeState,
    });
  });

  // 봉투 조건은 status 값을 가리지 않는다. 대기가 아닌 status(`ended` 등)도 엔진이 최상위
  // `status` 를 읽으므로 옛 모양을 그대로 둔다.
  it("대기가 아닌 status('ended')도 설정 에코를 펼친 모양을 그대로 둔다", () => {
    const flat = toEngineFlatShape({
      config: { mode: 'multi' },
      output: null,
      port: 'error',
      status: 'ended',
    });

    expect(flat).toEqual({ mode: 'multi', port: 'error', status: 'ended' });
  });

  // Parallel 핸들러는 output: null 에 분기 포트 전부를 배열로 싣는다. 완료 출력은 엔진이
  // 다시 만들고, `PARALLEL_ENGINE=off` 경로는 `_selectedPort` 가 없어 done 포트까지 여는
  // 지금 동작에 기댄다. 그래서 배열 포트는 봉투로 바꾸지 않는다.
  it('배열 포트(Parallel 분기 선언)는 설정 에코를 펼친 모양을 그대로 둔다', () => {
    const flat = toEngineFlatShape({
      config: { branchCount: 2 },
      output: null,
      port: ['branch_0', 'branch_1'],
    });

    expect(flat).toEqual({ branchCount: 2, port: ['branch_0', 'branch_1'] });
  });

  it('제어 필드도 설정 에코도 없으면 output 을 그대로 돌려준다', () => {
    expect(toEngineFlatShape({ config: {}, output: null })).toBeNull();
    expect(
      toEngineFlatShape({ config: {}, output: undefined }),
    ).toBeUndefined();
  });
});

describe('toDownstreamValue', () => {
  // 구조화 출력이 없는 옛 컨텍스트의 대체 경로다. 봉투는 사용자 `{ data }` 객체와 가를 수
  // 없어 제어 필드만 떼고 풀지 않는다(NERV Task CLE-T-ZJR3AF).
  it('엔진 봉투도 풀지 않고 제어 필드만 뗀다', () => {
    const envelope = toEngineFlatShape({
      config: {},
      output: [1, 2],
      port: 'default',
    });
    expect(toDownstreamValue(envelope)).toEqual({ data: [1, 2] });
  });

  it('객체 출력에서 엔진 제어 필드만 뗀다', () => {
    expect(
      toDownstreamValue({
        a: 1,
        _selectedPort: 'p',
        port: 'p',
        status: 's',
        _resumeState: {},
        _resumeCheckpoint: {},
      }),
    ).toEqual({ a: 1 });
  });

  it('제어 필드가 없으면 같은 참조를 돌려주고 원본을 바꾸지 않는다', () => {
    const plain = { a: 1 };
    expect(toDownstreamValue(plain)).toBe(plain);
    const withControl = { a: 1, _selectedPort: 'p' };
    toDownstreamValue(withControl);
    expect(withControl).toEqual({ a: 1, _selectedPort: 'p' });
  });

  it('사용자가 돌려준 { data } 객체는 봉투가 아니라 그대로다', () => {
    expect(toDownstreamValue({ data: [1] })).toEqual({ data: [1] });
  });

  it.each([[null], [undefined], [0], ['s'], [[1, 2]]])(
    '객체가 아닌 값 %p 은 그대로다',
    (v) => {
      expect(toDownstreamValue(v)).toBe(v);
    },
  );
});

describe('resolveNodeResultValue · resolveExecutionOutputValue', () => {
  const structured = (output: unknown) => ({ config: {}, output });

  it('구조화 캐시가 있으면 flat 봉투 대신 핸들러 output 을 돌려준다', () => {
    const caches = {
      structuredOutputCache: { n1: structured([1, 2]) },
      nodeOutputCache: { n1: { data: [1, 2], _selectedPort: 'default' } },
    };
    expect(resolveNodeResultValue(caches, 'n1')).toEqual([1, 2]);
  });

  it('구조화 output 이 falsy 여도(0 · 빈 문자열) 구조화 캐시를 쓴다', () => {
    const caches = {
      structuredOutputCache: { n1: structured(0) },
      nodeOutputCache: { n1: { other: true } },
    };
    expect(resolveNodeResultValue(caches, 'n1')).toBe(0);
  });

  it('구조화 캐시가 없으면 flat 값을 풀어 쓴다', () => {
    const caches = {
      nodeOutputCache: { n1: { a: 1, _selectedPort: 'p' } },
    };
    expect(resolveNodeResultValue(caches, 'n1')).toEqual({ a: 1 });
  });

  it('두 캐시 모두 없으면 undefined 다', () => {
    expect(
      resolveNodeResultValue({ nodeOutputCache: {} }, 'n1'),
    ).toBeUndefined();
  });

  it('resolveExecutionOutputValue 는 출력이 없으면(undefined · null) {} 를 돌려준다', () => {
    expect(resolveExecutionOutputValue({ nodeOutputCache: {} }, 'n1')).toEqual(
      {},
    );
    expect(
      resolveExecutionOutputValue(
        {
          structuredOutputCache: { n1: structured(null) },
          nodeOutputCache: {},
        },
        'n1',
      ),
    ).toEqual({});
  });

  it('resolveExecutionOutputValue 는 0 · 빈 문자열 · false 를 {} 로 바꾸지 않는다', () => {
    for (const v of [0, '', false]) {
      expect(
        resolveExecutionOutputValue(
          { structuredOutputCache: { n1: structured(v) }, nodeOutputCache: {} },
          'n1',
        ),
      ).toBe(v);
    }
  });
});

describe('withoutSelectedPort · storedOutputAsStructured (CLE-T-CE5YR3)', () => {
  it('withoutSelectedPort: `_selectedPort` 만 떼고 나머지 필드는 남긴다', () => {
    const value = { result: 1, port: 'yes', _selectedPort: 'yes' };
    expect(withoutSelectedPort(value)).toEqual({ result: 1, port: 'yes' });
    // 원본은 바꾸지 않는다.
    expect(value).toHaveProperty('_selectedPort', 'yes');
  });

  it('withoutSelectedPort: 표지가 없거나 객체가 아니면 받은 값 그대로다', () => {
    const plain = { result: 1 };
    expect(withoutSelectedPort(plain)).toBe(plain);
    const arr = [1, 2];
    expect(withoutSelectedPort(arr)).toBe(arr);
    expect(withoutSelectedPort(null)).toBeNull();
    expect(withoutSelectedPort('x')).toBe('x');
  });

  it('storedOutputAsStructured: 정규 모양이면 표지만 떼고 그대로 쓴다', () => {
    const stored = {
      config: { a: 1 },
      output: { messages: [] },
      status: 'waiting_for_input',
      _selectedPort: 'default',
    };
    expect(storedOutputAsStructured(stored)).toEqual({
      config: { a: 1 },
      output: { messages: [] },
      status: 'waiting_for_input',
    });
  });

  it('storedOutputAsStructured: 평면 값이면 output 으로 감싸고 표지는 싣지 않는다', () => {
    const structured = storedOutputAsStructured({
      value: 'x',
      _selectedPort: 'out',
    });
    expect(structured.config).toEqual({});
    expect(structured.output).toEqual({ value: 'x' });
    expect(JSON.stringify(structured)).not.toContain('_selectedPort');
  });
});

describe('toRoutedFlatOutput', () => {
  it('핸들러가 선언한 포트와 대기는 그대로 싣는다', () => {
    expect(
      toRoutedFlatOutput({ config: {}, output: { a: 1 }, port: 'x' }),
    ).toMatchObject({ a: 1, _selectedPort: 'x' });
    expect(
      toRoutedFlatOutput({
        config: {},
        output: { a: 1 },
        status: 'waiting_for_input',
      }),
    ).toMatchObject({ status: 'waiting_for_input' });
  });

  it('출력 데이터에 있는 같은 이름의 키는 고른 포트나 대기로 읽히지 않는다', () => {
    const output = { _selectedPort: 'x', status: 'waiting_for_input', a: 1 };
    expect(toRoutedFlatOutput({ config: {}, output })).toEqual({ a: 1 });
    expect(output).toEqual({
      _selectedPort: 'x',
      status: 'waiting_for_input',
      a: 1,
    });
  });

  it('대기가 아닌 status 데이터는 남긴다', () => {
    expect(
      toRoutedFlatOutput({ config: {}, output: { status: 'ok' } }),
    ).toEqual({ status: 'ok' });
  });

  it.each([[[1, 2]], ['없음'], [null]])(
    '객체가 아닌 출력 %j 은 그대로다',
    (output) => {
      expect(toRoutedFlatOutput({ config: {}, output })).toEqual(output);
    },
  );
});

describe('defaultOutputCaches', () => {
  it('구조화 캐시에는 원본을 두고 평면 캐시에서는 포트와 대기를 뗀다', () => {
    const { structured, flat } = defaultOutputCaches({
      status: 'waiting_for_input',
      a: 1,
    });
    expect(structured.output).toEqual({ status: 'waiting_for_input', a: 1 });
    expect(flat).toEqual({ a: 1 });
  });

  it('핸들러 출력과 모양이 같아도 선언한 포트와 대기를 따르지 않는다', () => {
    const { structured, flat } = defaultOutputCaches({
      config: {},
      output: { a: 1 },
      port: 'x',
      status: 'waiting_for_input',
    });
    expect(structured.output).toEqual({ a: 1 });
    expect(flat).not.toHaveProperty('_selectedPort');
    expect(flat).not.toHaveProperty('status', 'waiting_for_input');
  });
});
