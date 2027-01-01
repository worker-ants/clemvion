import {
  type CompiledRelationStep,
  conceptInstances,
  relationAdjacency,
} from './procedure-book-compile';
import {
  type DefinitionCheckContext,
  cycleLabel,
  edgeTarget,
  instanceTarget,
  procedureTarget,
} from './procedure-book-check-context';

/**
 * 절차 사이 연결과 개념에서 절차로 가는 길의 정의 검사: `next-cycle` · `unreachable-procedure` · `concept-*`.
 * 근거: NERV `CLE-SOP-BOOK-CHECK` 「정의 검사」. 원형은 agent-demo `packages/core/src/snapshot/builder.ts` 다.
 */

/** `next` 연결의 순환 하나 */
export interface NextCycle {
  /** 순환에서 정의 순서가 가장 앞선 절차 */
  first: string;
  /** 순환에 든 절차를 `first` 부터 연결을 따라 적는다. */
  ids: () => string[];
}

/**
 * `next` 연결의 순환을 모두 찾는다. 깊이 우선 탐색에서 되돌아가는 연결마다 순환 하나를 얻는다. 한 절차가 같은 절차를 두
 * 번 가리켜도 연결 하나로 보므로 같은 순환은 한 번만 나온다. agent-demo 는 처음 찾은 순환 하나만 냈다. 연결이 깊어도
 * 호출 스택이 넘치지 않게 반복문으로 돈다. 순환을 모두 모으지 않고 찾는 대로 하나씩 낸다.
 *
 * 순환 배열은 {@link NextCycle.ids} 를 부를 때만 만든다. 탐색 중인 경로에서 잘라 내므로 다음 순환을 받기 전에 불러야 한다.
 */
export function* findNextCycles(
  procedures: readonly { id: string; next: readonly string[] }[],
  order: ReadonlyMap<string, number>,
): Generator<NextCycle> {
  const nextOf = new Map(
    procedures.map((item) => [item.id, [...new Set(item.next)]]),
  );
  const rankOf = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  const state = new Map<string, 'open' | 'done'>();
  const depthOf = new Map<string, number>();
  for (const { id: root } of procedures) {
    if (state.has(root)) continue;
    const stack: { id: string; cursor: number }[] = [{ id: root, cursor: 0 }];
    const path: string[] = [root];
    // `ranks` 는 `path` 와 같은 자리의 정의 순번이고 `depthOf` 는 절차가 `path` 에 놓인 자리다.
    const ranks: number[] = [rankOf(root)];
    depthOf.set(root, 0);
    state.set(root, 'open');
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const targets = nextOf.get(frame.id) ?? [];
      if (frame.cursor >= targets.length) {
        state.set(frame.id, 'done');
        stack.pop();
        path.pop();
        ranks.pop();
        continue;
      }
      const target = targets[frame.cursor];
      frame.cursor += 1;
      if (!nextOf.has(target)) continue;
      const seen = state.get(target);
      if (seen === 'open') {
        const from = depthOf.get(target)!;
        let start = from;
        for (let depth = from + 1; depth < ranks.length; depth += 1) {
          if (ranks[depth] < ranks[start]) start = depth;
        }
        yield {
          first: path[start],
          ids: () => [...path.slice(start), ...path.slice(from, start)],
        };
      } else if (seen === undefined) {
        state.set(target, 'open');
        stack.push({ id: target, cursor: 0 });
        depthOf.set(target, path.length);
        path.push(target);
        ranks.push(rankOf(target));
      }
    }
  }
}

/** 시작 절차에서 `next` · `failure.onBusiness` 로 닿는 절차 ID */
function reachableProcedureIds(ctx: DefinitionCheckContext): Set<string> {
  const reachable = new Set(
    ctx.compiled
      .filter(({ compiled }) => compiled.entry)
      .map(({ compiled }) => compiled.id),
  );
  const queue = [...reachable];
  for (let head = 0; head < queue.length; head += 1) {
    const procedure = ctx.compiledById.get(queue[head]);
    if (procedure === undefined) continue;
    const onward = [...procedure.next];
    if (procedure.failure.onBusiness !== undefined) {
      onward.push(procedure.failure.onBusiness);
    }
    for (const id of onward) {
      if (reachable.has(id)) continue;
      reachable.add(id);
      queue.push(id);
    }
  }
  return reachable;
}

/**
 * 개념에서 `hops` 걸음 안에 닿는 절차. runner 가 개념에서 절차 후보를 모으는 걸음과 같다. 상위 클래스(`parent`)도
 * 한 걸음으로 본다. `only` 를 주면 그 관계만 따라간다.
 */
export function proceduresFromConcept(
  ctx: DefinitionCheckContext,
  adjacency: ReadonlyMap<string, readonly CompiledRelationStep[]>,
  start: string,
  only?: ReadonlySet<string>,
): Set<string> {
  const reached = new Set<string>();
  const seen = new Set([start]);
  let frontier = [start];
  for (
    let depth = 0;
    depth < ctx.relationMaxHops && frontier.length > 0;
    depth += 1
  ) {
    const next: string[] = [];
    for (const node of frontier) {
      for (const step of adjacency.get(node) ?? []) {
        if ((only !== undefined && !only.has(step.name)) || seen.has(step.to)) {
          continue;
        }
        seen.add(step.to);
        if (ctx.compiledById.has(step.to)) reached.add(step.to);
        else next.push(step.to);
      }
      const classId =
        ctx.instanceById.get(node)?.classId ??
        (ctx.classById.has(node) ? node : undefined);
      const parent =
        classId === undefined ? undefined : ctx.classById.get(classId)?.parent;
      if (parent !== undefined && !seen.has(parent)) {
        seen.add(parent);
        next.push(parent);
      }
    }
    frontier = next;
  }
  return reached;
}

export function checkProcedureGraph(ctx: DefinitionCheckContext): void {
  for (const cycle of findNextCycles(
    ctx.compiled.map(({ compiled }) => compiled),
    ctx.procedureOrder,
  )) {
    ctx.issues.error(
      'next-cycle',
      {
        kind: 'procedure',
        index: ctx.procedureOrder.get(cycle.first) ?? 0,
        // 결과에 담을 때만 순환 배열과 대상 문자열을 만든다.
        target: () => cycleLabel(cycle.ids()),
      },
      {},
    );
  }

  // 들어가는 길은 시작 절차 · 앞 절차의 next · failure.onBusiness 셋이다. 개념 관계는 후보를 모을 뿐 시작할 수
  // 없는 절차를 들여보내지 않는다.
  const reachable = reachableProcedureIds(ctx);
  const edgeTargets = new Set(ctx.definition.ontology.edges.map((e) => e.to));
  for (const { compiled, index } of ctx.compiled) {
    if (reachable.has(compiled.id) || ctx.extendedIds.has(compiled.id)) {
      continue;
    }
    ctx.issues.warning(
      edgeTargets.has(compiled.id)
        ? 'unreachable-procedure:concept-only'
        : 'unreachable-procedure:no-path',
      procedureTarget(index, compiled.id),
      {},
      'entry',
    );
  }

  const { ontology } = ctx.definition;
  const traversable = new Set(
    ontology.relations
      .filter((relation) => relation.traversable)
      .map((relation) => relation.name),
  );
  ontology.edges.forEach((edge, index) => {
    const to = ctx.compiledById.get(edge.to);
    if (
      to === undefined ||
      to.entry ||
      ctx.extendedIds.has(to.id) ||
      ctx.procedureById.has(edge.from) ||
      !traversable.has(edge.name)
    ) {
      return;
    }
    ctx.issues.warning('concept-to-non-entry', edgeTarget(index, edge), {});
  });

  const adjacency = relationAdjacency(ontology);
  const concepts = new Set(conceptInstances(ontology));
  ontology.instances.forEach((instance, index) => {
    if (!concepts.has(instance)) return;
    if (
      proceduresFromConcept(ctx, adjacency, instance.id, traversable).size > 0
    ) {
      return;
    }
    const at = instanceTarget(index, instance.id);
    if (proceduresFromConcept(ctx, adjacency, instance.id).size > 0) {
      ctx.issues.warning('concept-untraversable', at, {});
    } else {
      ctx.issues.warning('concept-without-procedure', at, {});
    }
  });
}
