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
  rotateToFirst,
} from './procedure-book-check-context';

/**
 * 절차 사이 연결과 개념에서 절차로 가는 길의 정의 검사: `next-cycle` · `unreachable-procedure` · `concept-*`.
 * 근거: NERV `CLE-SOP-BOOK-CHECK` 「정의 검사」. 원형은 agent-demo `packages/core/src/snapshot/builder.ts` 다.
 */

/**
 * `next` 연결의 순환을 모두 찾는다. 깊이 우선 탐색에서 되돌아가는 연결마다 순환 하나를 얻고 같은 순환은 한 번만
 * 돌려준다. agent-demo 는 처음 찾은 순환 하나만 냈다. 연결이 깊어도 호출 스택이 넘치지 않게 반복문으로 돈다.
 */
export function findNextCycles(
  procedures: readonly { id: string; next: readonly string[] }[],
  order: ReadonlyMap<string, number>,
): string[][] {
  const nextOf = new Map(procedures.map((item) => [item.id, item.next]));
  const state = new Map<string, 'open' | 'done'>();
  const found = new Map<string, string[]>();
  for (const { id: root } of procedures) {
    if (state.has(root)) continue;
    const stack: { id: string; cursor: number }[] = [{ id: root, cursor: 0 }];
    const path: string[] = [root];
    state.set(root, 'open');
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const targets = nextOf.get(frame.id) ?? [];
      if (frame.cursor >= targets.length) {
        state.set(frame.id, 'done');
        stack.pop();
        path.pop();
        continue;
      }
      const target = targets[frame.cursor];
      frame.cursor += 1;
      if (!nextOf.has(target)) continue;
      const seen = state.get(target);
      if (seen === 'open') {
        const cycle = rotateToFirst(path.slice(path.indexOf(target)), order);
        found.set(cycleLabel(cycle), cycle);
      } else if (seen === undefined) {
        state.set(target, 'open');
        stack.push({ id: target, cursor: 0 });
        path.push(target);
      }
    }
  }
  return [...found.values()];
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
      procedureTarget(ctx.procedureOrder.get(cycle[0]) ?? 0, cycleLabel(cycle)),
      `다음 절차(next) 연결이 순환합니다. 절차 연결에는 순환이 없어야 합니다`,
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
      'unreachable-procedure',
      procedureTarget(index, compiled.id),
      edgeTargets.has(compiled.id)
        ? `개념 관계가 가리키지만 시작 절차가 아니고(entry: false) 어느 절차의 next · failure.onBusiness 에도 없어 닿을 수 없습니다`
        : `시작 절차가 아니고 어느 절차의 next · failure.onBusiness 에도 없어 닿을 수 없습니다`,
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
    ctx.issues.warning(
      'concept-to-non-entry',
      edgeTarget(index, edge),
      `시작할 수 없는 절차(entry: false)로 가는 탐색 관계입니다. 이 개념으로 시작한 대화에서는 후보가 되지 않습니다. 절차를 시작 가능하게 바꾸거나 관계를 끊으세요`,
    );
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
      ctx.issues.warning(
        'concept-untraversable',
        at,
        `탐색하지 않는 관계(traversable: false)로만 절차에 이어져 있어 이 개념으로 분류돼도 절차를 찾지 못합니다`,
      );
    } else {
      ctx.issues.warning(
        'concept-without-procedure',
        at,
        `이 개념에서 관계로 닿는 절차가 없습니다. 이 개념으로 분류돼도 맞는 절차를 찾지 못해 되묻습니다`,
      );
    }
  });
}
