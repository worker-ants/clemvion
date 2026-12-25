import {
  evaluateGraphWarningRulesForGraph,
  GRAPH_WARNING_RULES_BY_TYPE,
  GraphRuleEdge,
  GraphRuleNode,
  sopAgentGraphWarningRules,
} from '../index';

const RULE_ID = 'sop_agent:out-of-scope-not-connected';

const sop = (config?: Record<string, unknown>, id = 's1'): GraphRuleNode => ({
  id,
  type: 'sop_agent',
  label: 'SOP',
  config,
});

const target: GraphRuleNode = { id: 't1', type: 'template', label: 'T' };

const edge = (
  sourceHandle: string | null | undefined,
  source = 's1',
  to = 't1',
): GraphRuleEdge => ({ source, target: to, sourceHandle, targetHandle: 'in' });

const warningsOf = (nodes: GraphRuleNode[], edges: GraphRuleEdge[]) =>
  evaluateGraphWarningRulesForGraph(
    { nodes, edges },
    (type) => GRAPH_WARNING_RULES_BY_TYPE[type],
  );

describe('sop_agent graphWarningRules (CLE-NODE-SOP-CONFIG 「그래프 경고」, REQ-SOPNODE-045)', () => {
  it('sop_agent 유형에 규칙 하나를 등록한다', () => {
    expect(GRAPH_WARNING_RULES_BY_TYPE.sop_agent).toBe(sopAgentGraphWarningRules);
    expect(sopAgentGraphWarningRules.map((r) => [r.id, r.severity])).toEqual([[RULE_ID, 'warning']]);
  });

  it('포트를 켰는데 연결선이 없으면 저장을 막지 않는 경고를 낸다', () => {
    const results = warningsOf([sop({ outOfScopePort: true }), target], [edge('completed')]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ ruleId: RULE_ID, severity: 'warning', nodeId: 's1' });
    expect(results[0].message).toBe(
      "Connect the out-of-scope port to another node. Until it's connected, out-of-scope inquiries aren't passed on and the agent keeps asking the customer to clarify.",
    );
  });

  it('out_of_scope 포트에 연결선이 있으면 내지 않는다', () => {
    expect(warningsOf([sop({ outOfScopePort: true }), target], [edge('out_of_scope')])).toEqual([]);
  });

  it('다른 노드의 out_of_scope 연결선이나 자기에게 들어오는 연결선은 세지 않는다', () => {
    const other = sop({ outOfScopePort: true }, 's2');
    const results = warningsOf(
      [sop({ outOfScopePort: true }), other, target],
      [edge('out_of_scope', 's2', 's1')],
    );
    expect(results.map((r) => r.nodeId)).toEqual(['s1']);
  });

  it.each([[undefined], [{}], [{ outOfScopePort: false }], [{ outOfScopePort: 'true' }]])(
    '포트가 꺼진 설정 %j 에는 내지 않는다',
    (config) => {
      expect(warningsOf([sop(config), target], [])).toEqual([]);
    },
  );
});
