import { WORKFLOW_LABEL_MAX_LENGTH } from '../../../modules/sop/book/workflow-label';
import { GRAPH_WARNING_RULES_BY_TYPE } from '@workflow/graph-warning-rules';
import { renderSummaryTemplate } from '@workflow/node-summary';
import { resolveEffectiveOutputPorts } from '../../../modules/workflow-assistant/tools/resolve-dynamic-ports';
import { evaluateMetadataBlockingErrors } from '../../core/metadata-validation';
import type { NodeDefinitionView } from '../../core/node-component.registry';
import {
  SOP_AGENT_CONNECTION_KEYS,
  collectSopAgentConfigIssues,
  sopAgentNodeConfigSchema,
  sopAgentNodeMetadata,
  sopAgentNodePorts,
  validateSopAgentConfig,
} from './sop-agent.schema';

const BOOK_ID = '11111111-1111-4111-8111-111111111111';
const INTEGRATION_ID = '22222222-2222-4222-8222-222222222222';
const LLM_ID = '33333333-3333-4333-8333-333333333333';
const KNOWLEDGE_BASE_ID = '44444444-4444-4444-8444-444444444444';

describe('SOP 에이전트 노드 등록 (CLE-NODE-SOP 「노드 등록」)', () => {
  it('AI 카테고리의 sop_agent 로 영문 표시 이름 · 부제를 단다', () => {
    expect(sopAgentNodeMetadata.type).toBe('sop_agent');
    expect(sopAgentNodeMetadata.category).toBe('ai');
    expect(sopAgentNodeMetadata.label).toBe('SOP Agent');
    expect(sopAgentNodeMetadata.description).toBe(
      'Handles requests by your approved procedures',
    );
    expect(sopAgentNodeMetadata.executionMetadata).toEqual({
      kind: 'standard',
    });
  });

  it('입력 in 과 출력 여섯 개를 등록하고 out_of_scope 만 설정에 따라 보인다 (REQ-SOPNODE-012)', () => {
    expect(sopAgentNodePorts.inputs).toEqual([
      { id: 'in', label: 'Input', type: 'data' },
    ]);
    expect(sopAgentNodePorts.outputs.map((p) => [p.id, p.type])).toEqual([
      ['completed', 'system'],
      ['handoff', 'system'],
      ['user_ended', 'system'],
      ['max_turns', 'system'],
      ['out_of_scope', 'system'],
      ['error', 'error'],
    ]);
    expect(sopAgentNodeMetadata.isDynamicPorts).toBe(true);
    expect(sopAgentNodeMetadata.dynamicPorts).toEqual({
      kind: 'config-gated',
      gates: [{ portId: 'out_of_scope', field: 'outOfScopePort' }],
    });
  });

  it.each([
    ['값이 없으면', {}],
    ['끄면', { outOfScopePort: false }],
  ])('범위 밖 문의 넘기기 설정이 %s 출력 포트는 다섯 개다', (_, config) => {
    expect(portIdsOf(config)).toEqual([
      'completed',
      'handoff',
      'user_ended',
      'max_turns',
      'error',
    ]);
  });

  it('켜면 out_of_scope 가 max_turns 와 error 사이에 생긴다', () => {
    expect(portIdsOf({ outOfScopePort: true })).toEqual([
      'completed',
      'handoff',
      'user_ended',
      'max_turns',
      'out_of_scope',
      'error',
    ]);
  });

  it('그래프 경고 규칙은 공유 패키지의 것을 그대로 싣는다 (REQ-SOPNODE-045)', () => {
    expect(sopAgentNodeMetadata.graphWarningRules).toBe(
      GRAPH_WARNING_RULES_BY_TYPE.sop_agent,
    );
    expect(sopAgentNodeMetadata.graphWarningRules?.map((r) => r.id)).toEqual([
      'sop_agent:out-of-scope-not-connected',
    ]);
  });
});

function portIdsOf(config: Record<string, unknown>): string[] {
  return resolveEffectiveOutputPorts(config, {
    metadata: sopAgentNodeMetadata,
    ports: sopAgentNodePorts,
  } as NodeDefinitionView).map((p) => p.id);
}

describe('SOP 에이전트 설정 스키마 (CLE-NODE-SOP-CONFIG 「설정 필드」)', () => {
  it('한도 셋의 기본값을 채운다 (REQ-SOPNODE-007)', () => {
    const parsed = sopAgentNodeConfigSchema.parse({});
    expect(parsed).toMatchObject({
      maxTransitionsPerTurn: 10,
      maxTurns: 30,
      toolTimeoutSec: 30,
    });
  });

  it('점수 하한의 기본값은 0.7 이고 지식 저장소에는 기본값이 없다 (REQ-SOPNODE-050)', () => {
    const parsed = sopAgentNodeConfigSchema.parse({});
    expect(parsed.ragThreshold).toBe(0.7);
    expect(parsed).not.toHaveProperty('knowledgeBaseId');
    expect(sopAgentNodeConfigSchema.parse({ ragThreshold: 0 })).toMatchObject({
      ragThreshold: 0,
    });
  });

  it('켜고 끄는 설정 둘의 기본값은 꺼짐이다 (REQ-SOPNODE-044)', () => {
    expect(sopAgentNodeConfigSchema.parse({})).toMatchObject({
      outOfScopePort: false,
      carryOverMessage: false,
    });
    expect(
      collectSopAgentConfigIssues({
        outOfScopePort: true,
        carryOverMessage: true,
      }),
    ).toEqual([]);
  });

  it.each(
    ['outOfScopePort', 'carryOverMessage'].flatMap((field) =>
      ['true', 1, null, {}, '{{ $json.on }}'].map(
        (value) => [field, value] as const,
      ),
    ),
  )(
    '%s=%p 는 참 · 거짓이 아니라 거부한다 (REQ-SOPNODE-044)',
    (field, value) => {
      const fields = collectSopAgentConfigIssues({ [field]: value }).map(
        (i) => i.field,
      );
      expect(new Set(fields)).toEqual(new Set([`config.${field}`]));
    },
  );

  it('승인 처리 셋의 기본값은 넘기기 · 24시간 · 편집자 이상이다 (CLE-SOP-APPROVAL 「노드 설정」)', () => {
    expect(sopAgentNodeConfigSchema.parse({})).toMatchObject({
      approvalAction: 'handoff',
      approvalTimeoutHours: 24,
      approverRole: 'editor',
    });
    for (const approvalTimeoutHours of [1, 72]) {
      expect(
        collectSopAgentConfigIssues({
          approvalAction: 'wait',
          approvalTimeoutHours,
          approverRole: 'admin',
        }),
      ).toEqual([]);
    }
  });

  it.each([
    ['approvalAction', 'approve'],
    ['approvalAction', ''],
    ['approvalAction', '{{ $json.mode }}'],
    ['approvalTimeoutHours', 0],
    ['approvalTimeoutHours', 73],
    ['approvalTimeoutHours', 1.5],
    ['approvalTimeoutHours', '24'],
    ['approverRole', 'viewer'],
    ['approverRole', '{{ $vars.role }}'],
  ])('%s=%p 는 정한 값이 아니라 거부한다', (field, value) => {
    const fields = collectSopAgentConfigIssues({ [field]: value }).map(
      (issue) => issue.field,
    );
    expect(new Set(fields)).toEqual(new Set([`config.${field}`]));
  });

  it('승인 시한과 결정할 역할은 기다릴 때만 화면에 보인다', () => {
    const uiOf = (field: 'approvalTimeoutHours' | 'approverRole') =>
      (
        sopAgentNodeConfigSchema.shape[field].meta() as {
          ui: { visibleWhen?: unknown };
        }
      ).ui;
    for (const field of ['approvalTimeoutHours', 'approverRole'] as const) {
      expect(uiOf(field).visibleWhen).toEqual({
        field: 'approvalAction',
        equals: 'wait',
      });
    }
  });

  it('절차집 버전을 고르는 필드를 두지 않는다 (REQ-SOPNODE-004)', () => {
    const keys = Object.keys(sopAgentNodeConfigSchema.shape);
    expect(keys).toContain('procedureBookId');
    expect(keys.some((k) => /version/i.test(k))).toBe(false);
  });

  it('connections 키는 http · cafe24 · makeshop · email · webhook · mcp 여섯이다', () => {
    expect([...SOP_AGENT_CONNECTION_KEYS]).toEqual([
      'http',
      'cafe24',
      'makeshop',
      'email',
      'webhook',
      'mcp',
    ]);
  });

  it('모르는 연결 키의 안내 문구에 고를 수 있는 키가 모두 있다', () => {
    const [issue] = collectSopAgentConfigIssues({
      connections: { shopify: BOOK_ID },
    });
    const keys = [...SOP_AGENT_CONNECTION_KEYS];
    const last = keys.pop();
    expect(issue.message).toBe(
      `Unknown connection key. Use ${keys.join(', ')} or ${last}.`,
    );
  });

  it('정상 설정은 문제 없이 통과한다', () => {
    expect(
      collectSopAgentConfigIssues({
        procedureBookId: BOOK_ID,
        procedureBookName: 'Cafe24 CS 표준',
        connections: { cafe24: INTEGRATION_ID, http: '' },
        llmConfigId: LLM_ID,
        model: 'gpt-4o-mini',
        replyLlmConfigId: '',
        replyModel: '{{ $vars.replyModel }}',
        maxTransitionsPerTurn: 50,
        maxTurns: 0,
        toolTimeoutSec: 5,
        knowledgeBaseId: KNOWLEDGE_BASE_ID,
        ragThreshold: 0,
      }),
    ).toEqual([]);
  });

  it('비어 있는 필수 필드는 저장 모양 검사에서 막지 않는다', () => {
    // 절차집이 비면 노드 경고가 실행을 막는다. 복제 · 가져오기가 참조를 비운 노드도 저장돼야 한다.
    expect(collectSopAgentConfigIssues({})).toEqual([]);
    expect(
      collectSopAgentConfigIssues({
        procedureBookId: '',
        llmConfigId: null,
        connections: { cafe24: null },
        knowledgeBaseId: '',
      }),
    ).toEqual([]);
  });

  it.each([
    ['maxTransitionsPerTurn', 0],
    ['maxTransitionsPerTurn', 51],
    ['maxTransitionsPerTurn', 2.5],
    ['maxTurns', -1],
    ['maxTurns', 201],
    ['toolTimeoutSec', 4],
    ['toolTimeoutSec', 121],
    ['toolTimeoutSec', '30'],
    ['ragThreshold', -0.1],
    ['ragThreshold', 1.1],
    ['ragThreshold', '0.7'],
  ])('%s=%p 는 범위 밖이라 거부한다 (REQ-SOPNODE-007)', (field, value) => {
    const issues = collectSopAgentConfigIssues({ [field]: value });
    expect(issues.map((i) => i.field)).toEqual([`config.${field}`]);
  });

  it('connections 에 모르는 키가 있으면 그 키를 짚어 거부한다 (REQ-SOPNODE-005)', () => {
    const issues = collectSopAgentConfigIssues({
      connections: { cafe24: INTEGRATION_ID, shopify: INTEGRATION_ID },
    });
    expect(issues.map((i) => i.field)).toEqual(['config.connections.shopify']);
  });

  it('connections 가 객체가 아니면 거부한다', () => {
    const issues = collectSopAgentConfigIssues({ connections: 'x' });
    expect(issues.map((i) => i.field)).toEqual(['config.connections']);
  });

  it.each([
    'procedureBookId',
    'llmConfigId',
    'replyLlmConfigId',
    'knowledgeBaseId',
  ])(
    '%s 에 UUID 모양이 아닌 문자열이나 문자열이 아닌 값이 오면 거부한다',
    (field) => {
      expect(
        collectSopAgentConfigIssues({ [field]: 'not-a-uuid' }).map(
          (i) => i.field,
        ),
      ).toEqual([`config.${field}`]);
      expect(
        collectSopAgentConfigIssues({ [field]: 123 }).map((i) => i.field),
      ).toEqual([`config.${field}`]);
    },
  );

  it.each([
    ['procedureBookId', '{{ $vars.bookId }}'],
    ['procedureBookName', '{{ $vars.bookName }}'],
    ['llmConfigId', '{{ $vars.llm }}'],
    ['replyLlmConfigId', '{{ $vars.llm }}'],
    ['knowledgeBaseId', '{{ $vars.kb }}'],
  ])('%s 의 표현식은 받지 않는다 (REQ-SOPNODE-008)', (field, value) => {
    const issues = collectSopAgentConfigIssues({ [field]: value });
    expect(issues.map((i) => i.field)).toEqual([`config.${field}`]);
    expect(issues[0].message).toMatch(/expression/i);
  });

  it.each(SOP_AGENT_CONNECTION_KEYS)(
    'connections.%s 의 표현식은 받지 않는다 (REQ-SOPNODE-008)',
    (key) => {
      const issues = collectSopAgentConfigIssues({
        connections: { [key]: '{{ $vars.integrationId }}' },
      });
      expect(issues.map((i) => i.field)).toEqual([`config.connections.${key}`]);
      expect(issues[0].message).toMatch(/expression/i);
    },
  );

  // 근거: [SOP 에이전트 노드 — 워크플로우 「검증」](CLE-NODE-SOP-WF)
  describe('workflows (REQ-SOPNODE-052)', () => {
    const WORKFLOW_ID = '55555555-5555-4555-8555-555555555555';
    const fieldsOf = (workflows: unknown) =>
      collectSopAgentConfigIssues({ workflows }).map((i) => i.field);

    it.each([
      ['적지 않음', undefined],
      ['null', null],
      ['빈 객체', {}],
      ['UUID', { '배송지 변경 가능 확인': WORKFLOW_ID }],
      ['고르지 않은 이름표', { '교환 접수': null }],
      ['비운 이름표', { '교환 접수': '' }],
      ['물려받은 속성과 같은 이름표', { constructor: WORKFLOW_ID }],
    ])('받는다: %s', (_, workflows) => {
      expect(fieldsOf(workflows)).toEqual([]);
    });

    it('적지 않으면 기본값도 채우지 않는다', () => {
      expect(sopAgentNodeConfigSchema.parse({})).not.toHaveProperty(
        'workflows',
      );
    });

    it('이름표 형식이 아닌 키는 그 키를 짚어 거부한다', () => {
      const issues = collectSopAgentConfigIssues({
        workflows: { '교환 접수': WORKFLOW_ID, ' 접수': WORKFLOW_ID },
      });
      expect(issues).toEqual([
        {
          field: 'config.workflows. 접수',
          message:
            'Not a workflow label. Use 1 to 40 letters, digits, spaces, _ or -, starting and ending with a letter or digit.',
        },
      ]);
    });

    it('안내 문구의 길이가 이름표 한도와 같다', () => {
      const [issue] = collectSopAgentConfigIssues({
        workflows: { ['가'.repeat(WORKFLOW_LABEL_MAX_LENGTH + 1)]: null },
      });
      expect(issue.message).toContain(`1 to ${WORKFLOW_LABEL_MAX_LENGTH} `);
    });

    it.each([['not-a-uuid'], [123], [{ id: WORKFLOW_ID }]])(
      '값이 %p 면 그 이름표를 짚어 거부한다',
      (value) => {
        expect(fieldsOf({ '교환 접수': value })).toEqual([
          'config.workflows.교환 접수',
        ]);
      },
    );

    it.each([['x'], [[]], [[WORKFLOW_ID]], [3]])(
      '객체가 아닌 %p 는 거부한다',
      (workflows) => {
        expect(fieldsOf(workflows)).toEqual(['config.workflows']);
      },
    );

    it('표현식은 받지 않는다 (REQ-SOPNODE-008)', () => {
      const issues = collectSopAgentConfigIssues({
        workflows: { '교환 접수': '{{ $vars.workflowId }}' },
      });
      expect(issues.map((i) => i.field)).toEqual([
        'config.workflows.교환 접수',
      ]);
      expect(issues[0].message).toMatch(/expression/i);
    });
  });

  it('모델 ID 두 필드는 표현식을 받는다 (REQ-SOPNODE-008)', () => {
    expect(
      collectSopAgentConfigIssues({
        model: '{{ $vars.model }}',
        replyModel: '{{ $vars.replyModel }}',
      }),
    ).toEqual([]);
  });

  it('validateConfig 는 같은 문제를 메시지로 돌려준다', () => {
    const errors = validateSopAgentConfig({ maxTurns: 500 });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('maxTurns');
  });
});

describe('SOP 에이전트 노드 경고 (CLE-NODE-SOP-CONFIG 「노드 경고」)', () => {
  it('절차집이 비어 있으면 실행 전 검증이 막는다 (REQ-SOPNODE-009)', () => {
    const rule = sopAgentNodeMetadata.warningRules?.find(
      (r) => r.id === 'sop_agent:no-procedure-book',
    );
    expect(rule).toBeDefined();
    expect(rule?.severity ?? 'blocking').toBe('blocking');
    for (const config of [{}, { procedureBookId: '' }]) {
      expect(
        evaluateMetadataBlockingErrors(sopAgentNodeMetadata, config),
      ).toContain(rule?.message);
    }
  });

  it('절차집을 고르면 노드 경고가 없다', () => {
    expect(
      evaluateMetadataBlockingErrors(sopAgentNodeMetadata, {
        procedureBookId: BOOK_ID,
        llmConfigId: LLM_ID,
      }),
    ).toEqual([]);
  });

  it('규칙 ID 는 sop_agent:no-procedure-book 하나다', () => {
    expect(sopAgentNodeMetadata.warningRules?.map((r) => r.id)).toEqual([
      'sop_agent:no-procedure-book',
    ]);
  });
});

describe('SOP 에이전트 캔버스 요약 (CLE-NODE-SOP-CONFIG 「캔버스 요약」)', () => {
  it('{절차집 이름} · {판단용 모델} 로 그린다', () => {
    expect(
      renderSummaryTemplate(sopAgentNodeMetadata.summaryTemplate, {
        procedureBookId: BOOK_ID,
        procedureBookName: 'Cafe24 CS 표준',
        model: 'gpt-4o-mini',
      }),
    ).toEqual({ text: 'Cafe24 CS 표준 · gpt-4o-mini', isWarning: false });
  });

  it('절차집 이름이 없으면 절차집 ID 를 경고 색으로 그린다', () => {
    const rendered = renderSummaryTemplate(
      sopAgentNodeMetadata.summaryTemplate,
      { procedureBookId: BOOK_ID, model: 'gpt-4o-mini' },
    );
    expect(rendered?.isWarning).toBe(true);
    expect(rendered?.text).toContain(`${BOOK_ID} · gpt-4o-mini`);
  });
});
