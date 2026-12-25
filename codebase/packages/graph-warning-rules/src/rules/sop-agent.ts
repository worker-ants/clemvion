import { GraphWarningRule } from '../types';

const OUT_OF_SCOPE_PORT = 'out_of_scope';

/**
 * 범위 밖 문의 넘기기(`outOfScopePort`)를 켰는데 `out_of_scope` 포트에 연결선이 없으면 저장을 막지 않고 알린다
 * (CLE-NODE-SOP-CONFIG 「그래프 경고」, REQ-SOPNODE-045). 연결하지 않은 포트는 끈 것과 같아서 실행은 계속 되묻는다.
 * 실행할 때의 연결 여부는 엔진이 같은 기준(그 포트에서 나가는 연결선)으로 따로 본다.
 */
export const sopAgentOutOfScopeNotConnectedRule: GraphWarningRule = {
  id: 'sop_agent:out-of-scope-not-connected',
  severity: 'warning',
  evaluate: (node, graph) => {
    if (node.config?.outOfScopePort !== true) return null;
    const connected = graph.edges.some(
      (edge) => edge.source === node.id && edge.sourceHandle === OUT_OF_SCOPE_PORT,
    );
    if (connected) return null;
    return {
      message:
        "Connect the out-of-scope port to another node. Until it's connected, out-of-scope inquiries aren't passed on and the agent keeps asking the customer to clarify.",
    };
  },
};

export const sopAgentGraphWarningRules: readonly GraphWarningRule[] = [
  sopAgentOutOfScopeNotConnectedRule,
];
