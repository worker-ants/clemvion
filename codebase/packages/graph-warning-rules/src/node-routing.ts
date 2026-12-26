/**
 * 노드 유형마다 실행이 끝난 뒤 출력 연결선이 어떻게 열리는지. 순환을 빠져나갈 수 있는지 판정할 때 쓴다
 * (CLE-WF-EDGE 「순환은 경고만 하고 막지 않는다」).
 *
 * 포트 목록의 정본은 백엔드 노드 스키마의 `outputs` · `dynamicPorts` 다. 백엔드 테스트
 * `nodes/core/node-routing-parity.spec.ts` 가 등록된 유형이 빠짐없이 있는지와 포트가 같은지를 대조한다.
 */

type NodeConfig = Record<string, unknown>;

export interface NodeRouting {
  /**
   * 하나를 골라 여는 정상 결과 포트(`error` 제외). 없거나 빈 목록이면 정상 연결선이 함께 열린다.
   * 설정이 예상한 모양이 아니어서 포트를 알 수 없으면 `null` 을 돌려준다.
   */
  selectablePorts?: (config: NodeConfig) => readonly string[] | null;
  /** 연결하지 않으면 엔진이 고르지 않는 정상 결과 포트. */
  portsNeedingEdge?: readonly string[];
  /** 에러 처리 정책과 상관없이 `error` 포트가 있는지. */
  hasErrorPort?: boolean;
}

const ERROR_PORT = 'error';
/** 출력 포트가 적히지 않은 연결선은 저장할 때 이 포트로 채워진다. */
const DEFAULT_PORT = 'out';
const PORT_ID_SLUG = /^[a-zA-Z0-9_-]{1,64}$/;

/** 배열 필드를 객체 목록으로 읽는다. 비어 있으면 `[]`, 모양이 다르면 `null` 이다. */
function readEntries(value: unknown): NodeConfig[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  return value.every((v) => typeof v === 'object' && v !== null)
    ? (value as NodeConfig[])
    : null;
}

/** 백엔드 `resolveStablePortId` 와 같은 규칙. */
function stablePortId(id: unknown, fallback: string): string {
  const trimmed = typeof id === 'string' ? id.trim() : '';
  return PORT_ID_SLUG.test(trimmed) ? trimmed : fallback;
}

function entryPorts(
  value: unknown,
  prefix: string,
  rest: readonly string[],
): readonly string[] | null {
  const entries = readEntries(value);
  if (!entries) return null;
  return [
    ...entries.map((entry, i) => stablePortId(entry.id, `${prefix}_${i}`)),
    ...rest,
  ];
}

/**
 * `type: 'port'` 인 버튼의 포트. 링크 버튼은 포트를 만들지 않는다. 백엔드의 버튼 포트 계산과 같게 ID 의 글자를
 * 검사하지 않고 그대로 쓴다.
 */
function buttonPorts(value: unknown, prefix: string): string[] | null {
  const buttons = readEntries(value);
  if (!buttons) return null;
  return buttons.flatMap(({ type, id }, i) => {
    if (type !== 'port') return [];
    return typeof id === 'string' && id.length > 0 ? id : `${prefix}_${i}`;
  });
}

/** 캐러셀은 전체 버튼에 더해 항목마다 다른 버튼과 모든 항목이 함께 쓰는 버튼도 포트가 된다. */
function carouselPorts(config: NodeConfig): readonly string[] | null {
  const items = config.mode === 'static' ? readEntries(config.items) : [];
  if (!items) return null;
  const groups = [
    ...items.map((item, i) => buttonPorts(item.buttons, `items_${i}_btn`)),
    buttonPorts(config.itemButtons, 'itemBtn'),
    buttonPorts(config.buttons, 'btn'),
  ];
  return groups.includes(null) ? null : groups.flatMap((ports) => ports ?? []);
}

const isMultiTurn = (config: NodeConfig): boolean =>
  config.mode === 'multi_turn';

const TOGETHER: NodeRouting = {};
const SUCCESS_OR_ERROR: NodeRouting = { hasErrorPort: true };
const BUTTONS: NodeRouting = {
  selectablePorts: (config) => buttonPorts(config.buttons, 'btn'),
};

/** 등록된 노드 유형 전체. 새 유형을 더하면 여기에도 넣는다. */
export const NODE_ROUTING: ReadonlyMap<string, NodeRouting> = new Map(
  Object.entries<NodeRouting>({
    // 결과에 따라 정상 결과 포트를 고른다.
    if_else: { selectablePorts: () => ['true', 'false'] },
    switch: {
      selectablePorts: (config) =>
        entryPorts(config.cases, 'case', ['default']),
    },
    text_classifier: {
      selectablePorts: (config) =>
        entryPorts(config.categories, 'class', ['fallback']),
      hasErrorPort: true,
    },
    ai_agent: {
      selectablePorts: (config) =>
        entryPorts(
          config.conditions,
          'cond',
          isMultiTurn(config) ? ['user_ended', 'max_turns'] : ['out'],
        ),
      hasErrorPort: true,
    },
    information_extractor: {
      selectablePorts: (config) =>
        isMultiTurn(config)
          ? ['completed', 'user_ended', 'max_turns']
          : ['out'],
      hasErrorPort: true,
    },
    sop_agent: {
      selectablePorts: (config) => [
        'completed',
        'handoff',
        'user_ended',
        'max_turns',
        ...(config.outOfScopePort === true ? ['out_of_scope'] : []),
      ],
      portsNeedingEdge: ['out_of_scope'],
      hasErrorPort: true,
    },
    template: BUTTONS,
    table: BUTTONS,
    chart: BUTTONS,
    carousel: { selectablePorts: carouselPorts },

    // 정상 결과가 하나이고 실패하면 `error` 포트를 고른다.
    http_request: SUCCESS_OR_ERROR,
    database_query: SUCCESS_OR_ERROR,
    cafe24: SUCCESS_OR_ERROR,
    makeshop: SUCCESS_OR_ERROR,
    send_email: SUCCESS_OR_ERROR,
    code: SUCCESS_OR_ERROR,
    workflow: SUCCESS_OR_ERROR,

    // 정상 연결선이 함께 열린다.
    manual_trigger: TOGETHER,
    transform: TOGETHER,
    variable_declaration: TOGETHER,
    variable_modification: TOGETHER,
    split: TOGETHER,
    merge: TOGETHER,
    filter: TOGETHER,
    form: TOGETHER,
    loop: TOGETHER,
    foreach: TOGETHER,
    map: TOGETHER,
    parallel: TOGETHER,
    background: TOGETHER,
  }),
);

/** 엔진이 `error` 포트를 고를 수 있는지. 에러 처리 정책이 「에러 포트로 라우팅」이면 어느 노드든 고른다. */
function canSelectErrorPort(routing: NodeRouting, config: NodeConfig): boolean {
  const handling = config.errorHandling as
    { policy?: unknown } | null | undefined;
  return (
    routing.hasErrorPort === true || handling?.policy === 'route_to_error_port'
  );
}

/**
 * 노드의 결과 가운데 `inside` 안으로 이어지지 않는 것이 있는지. 그런 결과가 나오면 실행이 `inside` 를
 * 벗어나거나 거기서 끝난다.
 *
 * @param edges 이 노드에서 나가는 연결선
 */
export function hasExit(
  node: { type: string; config?: NodeConfig },
  edges: readonly { target: string; sourceHandle?: string | null }[],
  inside: ReadonlySet<string>,
): boolean {
  const routing = NODE_ROUTING.get(node.type);
  if (!routing) return true;

  const config = node.config ?? {};
  const staysInside = (group: typeof edges): boolean =>
    group.some((e) => inside.has(e.target));
  const errorEdges = edges.filter((e) => e.sourceHandle === ERROR_PORT);
  const normalEdges = edges.filter((e) => e.sourceHandle !== ERROR_PORT);

  // 비어 있는 `error` 포트는 출구로 치지 않는다. 실패해야만 끝나는 순환은 경고할 대상이다.
  if (
    errorEdges.length > 0 &&
    canSelectErrorPort(routing, config) &&
    !staysInside(errorEdges)
  ) {
    return true;
  }

  const ports = routing.selectablePorts?.(config);
  if (ports === null) return true;
  if (!ports?.length) return !staysInside(normalEdges);
  return ports.some((port) => {
    const group = normalEdges.filter(
      (e) => (e.sourceHandle || DEFAULT_PORT) === port,
    );
    if (group.length === 0) return !routing.portsNeedingEdge?.includes(port);
    return !staysInside(group);
  });
}
