import * as path from 'node:path';
import {
  TRIGGER_DATA_READERS,
  diffTriggerDataReaders,
  findTriggerDataReads,
  listTriggerDataReaders,
} from './trigger-data-readers-guard';

/**
 * 실행 컨텍스트의 `triggerData` 를 `triggerDataOf` 밖에서 읽지 못하게 한다(NERV Task `CLE-T-8Y9B9S`).
 *
 * 워크플로우 노드의 동기 호출(`executeInline`)은 부모 실행의 context 를 같이 쓴다. 그래서 서브 워크플로우 안에서도
 * `context.triggerData` 에는 부모 실행이 웹채팅 시작 때 검증한 `identity` 가 남아 있다. 서브 워크플로우 안의 노드는
 * `identity` 를 보지 않는다([워크플로우 호출 노드 「고객 식별」](CLE-NODE-SUBWF#고객-식별), REQ-SUBWF-032). 규칙의
 * 설명은 `triggerDataOf` 의 JSDoc 에 있다.
 *
 * `triggerData` 는 공개 필드라 다른 코드가 직접 읽으면 이 규칙을 건너뛴다. 그래서 운영 코드에서 그 이름을 읽는
 * 지점을 모두 세어 허용 목록과 맞춘다. 노드 핸들러는 `triggerData` 를 읽지 않는다는 원칙
 * ([표현식 변수 「Rationale」](CLE-WF-EXPR-VARS#rationale))도 같이 지킨다.
 *
 * 새 지점이 걸리면 실패 출력의 `added` 에 나온다. `triggerDataOf` 를 거치게 고친다. `ExecutionContext` 를 읽지 않는
 * 지점(같은 이름의 다른 객체)만 이유를 적어 `TRIGGER_DATA_READERS` 에 올린다. `missing` 은 코드에서 없어진 지점이니
 * 목록에서 지운다.
 */
describe('triggerData 읽기 지점 허용 목록', () => {
  const repoRoot = path.resolve(__dirname, '../../../../..');
  const srcDir = path.resolve(__dirname, '../..');
  const found = listTriggerDataReaders(repoRoot, srcDir);

  it('triggerData 를 읽는 지점이 허용 목록과 같다', () => {
    expect(
      diffTriggerDataReaders(found, Object.keys(TRIGGER_DATA_READERS)),
    ).toEqual({ added: [], missing: [] });
  });

  it('[전제] 스캔이 관문의 읽기를 찾는다', () => {
    expect(found).toContain(
      'codebase/backend/src/modules/execution-engine/utils/sub-workflow-identity.ts::triggerDataOf::property',
    );
  });
});

describe('diffTriggerDataReaders', () => {
  it('목록에 없는 지점은 added, 코드에 없는 지점은 missing 으로 나눈다', () => {
    expect(diffTriggerDataReaders(['a', 'b'], ['b', 'c'])).toEqual({
      added: ['a'],
      missing: ['c'],
    });
  });
});

describe('findTriggerDataReads', () => {
  it.each<[string, string, string]>([
    [
      '속성 접근',
      `function a(context) { return context.triggerData; }`,
      'a::property',
    ],
    [
      '옵셔널 체이닝으로 identity 까지 읽기',
      `function a(context) { return context?.triggerData?.identity; }`,
      'a::property',
    ],
    [
      '단언으로 감싼 속성 접근',
      `function a(context) { return (context as X).triggerData!.body; }`,
      'a::property',
    ],
    [
      '복합 대입(??=)',
      `function a(context) { context.triggerData ??= {}; }`,
      'a::property',
    ],
    [
      '대입의 오른쪽',
      `function a(context, other) { other.triggerData = context.triggerData; }`,
      'a::property',
    ],
    [
      '원소 접근',
      `function a(context) { return context['triggerData']; }`,
      'a::element',
    ],
    [
      '템플릿 문자열 원소 접근',
      'function a(context) { return context[`triggerData`]; }',
      'a::element',
    ],
    [
      '변수 구조 분해',
      `function a(context) { const { triggerData } = context; return triggerData; }`,
      'a::destructure',
    ],
    [
      '이름을 바꾼 구조 분해',
      `function a(context) { const { triggerData: t } = context; return t; }`,
      'a::destructure',
    ],
    [
      '중첩 구조 분해',
      `function a(job) { const { context: { triggerData } } = job; return triggerData; }`,
      'a::destructure',
    ],
    [
      '매개변수 구조 분해',
      `function a({ triggerData }: ExecutionContext) { return triggerData; }`,
      'a::destructure',
    ],
    [
      'for-of 선언 구조 분해',
      `function a(list) { for (const { triggerData } of list) use(triggerData); }`,
      'a::destructure',
    ],
    [
      '구조 분해 대입',
      `function a(context) { let triggerData; ({ triggerData } = context); }`,
      'a::destructure',
    ],
    [
      '이름을 바꾼 구조 분해 대입',
      `function a(context) { let t; ({ triggerData: t } = context); }`,
      'a::destructure',
    ],
    [
      '중첩 구조 분해 대입',
      `function a(job) { let triggerData; ({ context: { triggerData } } = job); }`,
      'a::destructure',
    ],
    [
      '배열 안 구조 분해 대입',
      `function a(list) { let triggerData; [{ triggerData }] = list; }`,
      'a::destructure',
    ],
    [
      'in 검사',
      `function a(context) { return 'triggerData' in context; }`,
      'a::in',
    ],
    [
      'Reflect.get',
      `function a(context) { return Reflect.get(context, 'triggerData'); }`,
      'a::argument',
    ],
    [
      'Object.getOwnPropertyDescriptor',
      `function a(context) { return Object.getOwnPropertyDescriptor(context, 'triggerData'); }`,
      'a::argument',
    ],
  ])('%s 를 잡는다', (_label, source, expected) => {
    expect(findTriggerDataReads(source)).toEqual([expected]);
  });

  it('클래스 메서드 · 화살표 함수 변수는 그 이름으로 묶는다', () => {
    const source = `
      class S { m(context) { return context.triggerData; } }
      const f = (context) => context['triggerData'];
    `;
    expect(findTriggerDataReads(source)).toEqual(['f::element', 'm::property']);
  });

  it.each<[string, string]>([
    [
      '단순 대입의 왼쪽',
      `function a(context, data) { context.triggerData = data; }`,
    ],
    [
      '괄호 · 단언으로 감싼 대입의 왼쪽',
      `function a(context, data) { (context.triggerData as X) = data; }`,
    ],
    [
      '원소 대입의 왼쪽',
      `function a(context, data) { context['triggerData'] = data; }`,
    ],
    ['delete', `function a(context) { delete context.triggerData; }`],
    [
      '객체 리터럴 속성(넣기)',
      `function a(data) { return { triggerData: data }; }`,
    ],
    [
      '객체 리터럴 단축 속성(넣기)',
      `function a(triggerData) { return { ...(triggerData ? { triggerData } : {}) }; }`,
    ],
    [
      '객체 리터럴을 대입의 오른쪽에 둔 것',
      `function a(triggerData) { let o; o = { triggerData }; }`,
    ],
    [
      '형 위치의 이름',
      `function a(context: Pick<ExecutionContext, 'triggerData'>): ExecutionContext['triggerData'] { return undefined; }`,
    ],
    ['인터페이스 선언', `interface C { triggerData?: TriggerExpressionData; }`],
    [
      '주석',
      `function a(context) { /* context.triggerData */ // context['triggerData']
      }`,
    ],
    ['로그 문구', `function a(log) { log('triggerData missing'); }`],
    ['다른 이름', `function a(context) { return context.triggerDataOf; }`],
  ])('%s 는 잡지 않는다', (_label, source) => {
    expect(findTriggerDataReads(source)).toEqual([]);
  });

  // 실제로는 읽지만 이름이 그 자리에 없어서 놓치는 모양이다. 가드를 넓혀 잡게 되면 위 「잡는다」 쪽으로 옮긴다.
  it.each<[string, string]>([
    [
      '펼친 사본의 값을 돌며 읽기',
      `function a(context) { const triggerDataLabel = 1; for (const v of Object.values({ ...context })) use(v); }`,
    ],
    [
      '이름을 변수에 담은 동적 접근',
      `function a(context) { const key = 'triggerData'; return context[key]; }`,
    ],
    [
      '이름을 이어 붙인 동적 접근',
      `function a(context) { const triggerDataLabel = 1; return context['trigger' + 'Data']; }`,
    ],
    [
      'for-of 머리의 구조 분해 대입',
      `function a(list) { let triggerData; for ({ triggerData } of list) use(triggerData); }`,
    ],
  ])('[한계] %s 는 잡지 못한다', (_label, source) => {
    // 소스에 이름이 없으면 AST 판정 전에 빈 배열이 돌아오므로, 판정까지 갔는지 확인한다.
    expect(source).toContain('triggerData');
    expect(findTriggerDataReads(source)).toEqual([]);
  });

  it('펼친 사본에서 이름으로 읽으면 잡는다', () => {
    expect(
      findTriggerDataReads(
        `function a(context) { const copy = { ...context }; return copy.triggerData; }`,
      ),
    ).toEqual(['a::property']);
  });
});
