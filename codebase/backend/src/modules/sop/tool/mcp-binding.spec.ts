import type { McpOpTarget } from '../../../nodes/integration/_ops/integration-ops.types';
import { type McpBinding, mcpBindingAdapter } from './mcp-binding';
import {
  SopBindingInvalidError,
  type ValueExpressionContext,
} from './value-expression';

/** MCP 바인딩 어댑터(`CLE-SOP-TOOL-SERVICE-MCP`) 단위 테스트. */

const INPUT_SCHEMA = {
  type: 'object',
  properties: { ticket_id: { type: 'string' } },
  required: ['ticket_id'],
};

const ctx: ValueExpressionContext = {
  inputFields: new Set(['접수번호', '수량', '메모']),
  input: { 접수번호: 'T-1', 수량: 2 },
  principalUserId: 'member-1',
};

function binding(overrides: Partial<McpBinding> = {}): McpBinding {
  return {
    service: 'mcp',
    operation: 'get_ticket',
    params: { ticket_id: '$input.접수번호' },
    inputSchema: INPUT_SCHEMA,
    output: { 상태: 'status' },
    ...overrides,
  };
}

function resolved(value: McpBinding = binding()) {
  const found = mcpBindingAdapter(value);
  if (found === null) throw new Error('binding did not resolve');
  return found;
}

const targetOf = (value: McpBinding) =>
  resolved(value).buildTarget(ctx, { write: false }) as McpOpTarget;

const text = (value: string) => ({ type: 'text', text: value });

describe('mcpBindingAdapter', () => {
  it('operation 은 도구 이름이고 서비스만으로 쓰기라고 보지 않는다', () => {
    expect(resolved()).toMatchObject({
      operation: 'get_ticket',
      operationWrite: false,
      scopeOperation: null,
      mainWriteContext: {},
    });
  });

  it('인자의 값 식을 풀고 규격 사본을 함께 넘긴다. 실행 키는 싣지 않는다', () => {
    const value = binding({
      params: {
        ticket_id: '$input.접수번호',
        // 종류를 바꾸지 않는다.
        count: '$input.수량',
        member: '$principal.userId',
        // 값이 없는 선택 입력은 인자를 뺀다.
        memo: '$input.메모',
        filter: { memo: '$input.메모', tags: ['$$vip', '$input.메모'] },
      },
    });
    const target = resolved(value).buildTarget(ctx, {
      write: true,
      actionKey: {
        executionId: 'e-1',
        nodeId: 'n-1',
        caseId: 'c-1',
        pendingActionId: 'p-1',
      },
    });
    expect(target).toEqual({
      service: 'mcp',
      tool: 'get_ticket',
      args: {
        ticket_id: 'T-1',
        count: 2,
        member: 'member-1',
        filter: { tags: ['$vip'] },
      },
      inputSchema: INPUT_SCHEMA,
    });
  });

  it('인자가 없는 도구도 부른다', () => {
    expect(targetOf(binding({ params: undefined })).args).toEqual({});
  });

  it('규격 사본이 없으면 바인딩 결함이다', () => {
    expect(() => targetOf(binding({ inputSchema: undefined }))).toThrow(
      SopBindingInvalidError,
    );
  });

  describe('응답의 뿌리', () => {
    it.each<[string, Record<string, unknown>, unknown]>([
      [
        'structuredContent 를 글보다 먼저 쓴다',
        {
          structuredContent: { status: 'open' },
          content: [text('{"status":"closed"}')],
        },
        { status: 'open' },
      ],
      [
        'JSON 객체로 적은 글은 그 값이다',
        { content: [text('{"status":"open"}')] },
        { status: 'open' },
      ],
      [
        '여러 글은 줄바꿈으로 잇는다. 이은 글이 JSON 배열이면 그 값이다',
        { content: [text('[1,'), text('2]')] },
        [1, 2],
      ],
      [
        'JSON 이 아니면 이은 글 그대로다',
        { content: [text('처리 중'), text('입니다')] },
        '처리 중\n입니다',
      ],
      ['JSON 이어도 단일 값이면 글이다', { content: [text('12')] }, '12'],
      ['null 도 글이다', { content: [text('null')] }, 'null'],
      ['글이 없으면 빈 객체다', { content: [] }, {}],
    ])('%s', (_label, raw, body) => {
      expect(resolved().readBody(raw)).toEqual({ ok: true, body });
    });

    it('이미지 · 오디오 · 리소스는 읽지 않고 종류마다 개수만 알린다', () => {
      const raw = {
        content: [
          { type: 'image', data: 'aGk=', mimeType: 'image/png' },
          text('{"status":"open"}'),
          { type: 'image', data: 'aGk=', mimeType: 'image/png' },
          { type: 'resource_link', uri: 'file:///a', name: 'a' },
          { type: 'server-made-type', text: 'x' },
        ],
      };
      expect(resolved().readBody(raw)).toEqual({
        ok: true,
        body: { status: 'open' },
        droppedContent: { image: 2, resource_link: 1 },
      });
    });

    it.each([
      [
        '글',
        (size: number) => ({ content: [text('가'.repeat(size / 3))] }),
        102_400 - 1,
      ],
      [
        'structuredContent',
        (size: number) => ({
          // {"v":""} 가 8바이트다.
          structuredContent: { v: 'a'.repeat(size - 8) },
          content: [],
        }),
        102_400,
      ],
    ])(
      '%s 의 크기가 한도(UTF-8 바이트)를 넘으면 읽지 않는다',
      (_label, sized, limit) => {
        expect(resolved().readBody(sized(limit)).ok).toBe(true);
        expect(resolved().readBody(sized(limit + 3))).toEqual({
          ok: false,
          reason: 'too_large',
        });
      },
    );

    it('크기를 넘어도 읽지 않은 content 의 개수는 알린다', () => {
      const raw = {
        content: [
          text('a'.repeat(102_401)),
          { type: 'audio', data: 'aGk=', mimeType: 'audio/wav' },
        ],
      };
      expect(resolved().readBody(raw)).toEqual({
        ok: false,
        reason: 'too_large',
        droppedContent: { audio: 1 },
      });
    });

    it.each<[string, Partial<McpBinding>, boolean]>([
      ['output', { output: { 상태: 'status' } }, true],
      ['rows', { output: undefined, rows: { path: '', fields: {} } }, true],
      ['owner.path', { output: undefined, owner: { path: 'member' } }, true],
      ['없음', { output: undefined }, false],
      [
        'owner.check 만',
        { output: undefined, owner: { check: 'orders.get' } },
        false,
      ],
    ])('응답에서 읽는 것: %s', (_label, overrides, reads) => {
      const raw = {
        content: [
          text('a'.repeat(102_401)),
          { type: 'image', data: 'aGk=', mimeType: 'image/png' },
        ],
      };
      expect(resolved(binding(overrides)).readBody(raw)).toEqual(
        reads
          ? { ok: false, reason: 'too_large', droppedContent: { image: 1 } }
          : { ok: true, body: {} },
      );
    });
  });
});
