import { existsSync } from 'node:fs';
import { SOP_EVAL_USAGE, type SopEvalLiveArgs } from './sop-eval-args';
import {
  isSopLiveScenarioSet,
  SOP_LIVE_DEFAULT_SCENARIO_SET,
  SOP_LIVE_SCENARIO_SETS,
} from './sop-eval-sets';
import { sopGoldenScenarioSetPath } from './sop-golden-run';
import { loadSopGoldenWorld } from './sop-golden-world';
import { loadSopLiveWorld, SOP_LIVE_SCENARIO_WORLDS } from './sop-live-run';
import { loadSopTemplateWorld } from './sop-template-world';

/** 묶음 이름 목록이 읽으면 안 되는 모듈. 세계와 그 픽스처 도구다 */
const WORLD_MODULES = [
  './sop-golden-world',
  './sop-template-world',
  './sop-golden-tools',
  './sop-golden-tool-handlers',
  './sop-template-tools',
];

/**
 * 세계 모듈을 불러오면 던지게 해 두고 파일 하나를 새 모듈 레지스트리로 불러온다. 던진 오류를 돌려주고, 던지지
 * 않았으면 null 이다.
 */
function loadWithWorldsBlocked(file: string): unknown {
  let error: unknown = null;
  jest.isolateModules(() => {
    for (const name of WORLD_MODULES) {
      jest.doMock(name, () => {
        throw new Error(`${name} loaded`);
      });
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require(file);
    } catch (err) {
      error = err;
    } finally {
      for (const name of WORLD_MODULES) jest.dontMock(name);
    }
  });
  return error;
}

describe('--live 시나리오 묶음 표', () => {
  it('묶음은 template · golden 이고 기본은 template 이다', () => {
    expect(SOP_LIVE_SCENARIO_SETS).toEqual(['template', 'golden']);
    expect(SOP_LIVE_DEFAULT_SCENARIO_SET).toBe('template');
  });

  it('세계 로더 표의 키가 묶음 이름과 같다', () => {
    expect(Object.keys(SOP_LIVE_SCENARIO_WORLDS).sort()).toEqual(
      [...SOP_LIVE_SCENARIO_SETS].sort(),
    );
  });

  it.each(SOP_LIVE_SCENARIO_SETS)(
    '%s 묶음은 eval/sop/scenarios 에 대본 파일이 있다',
    (name) => {
      expect(existsSync(sopGoldenScenarioSetPath(name))).toBe(true);
    },
  );

  it.each(SOP_LIVE_SCENARIO_SETS)(
    '%s 묶음의 로더는 픽스처 도구를 만들 수 있는 평가 세계를 돌려준다',
    (name) => {
      const world = loadSopLiveWorld(name);
      const tools = world.createTools({
        now: world.now,
        bookOf: () => world.book,
        roles: [],
      });

      expect(world.now).toBeInstanceOf(Date);
      expect(Object.keys(world.principals).length).toBeGreaterThan(0);
      expect(world.book.procedures.length).toBeGreaterThan(0);
      expect(typeof tools.call).toBe('function');
      expect(typeof tools.principalRoles).toBe('function');
      expect(typeof tools.inject).toBe('function');
    },
  );

  it('템플릿 묶음은 템플릿 세계를, 골든셋 묶음은 골든셋 세계를 읽는다', () => {
    const toolIds = (world: { book: { tools: { id: string }[] } }) =>
      world.book.tools.map((tool) => tool.id);

    expect(toolIds(loadSopLiveWorld('template'))).toEqual(
      toolIds(loadSopTemplateWorld()),
    );
    expect(toolIds(loadSopLiveWorld('golden'))).toEqual(
      toolIds(loadSopGoldenWorld()),
    );
    expect(toolIds(loadSopTemplateWorld())).not.toEqual(
      toolIds(loadSopGoldenWorld()),
    );
  });

  it('사용법의 --live 줄이 묶음 이름을 모두 적는다', () => {
    const liveLine = SOP_EVAL_USAGE.split('\n').findIndex((line) =>
      line.includes('-- --live'),
    );
    const liveUsage = SOP_EVAL_USAGE.split('\n')
      .slice(liveLine, liveLine + 2)
      .join('\n');

    expect(liveLine).toBeGreaterThanOrEqual(0);
    expect(liveUsage).toContain('[--scenarios template|golden]');
    expect(liveUsage).toContain(
      `[--scenarios ${SOP_LIVE_SCENARIO_SETS.join('|')}]`,
    );
  });

  it.each(['template', 'golden'])('%j 는 묶음 이름이다', (value) => {
    expect(isSopLiveScenarioSet(value)).toBe(true);
  });

  it.each([
    'other',
    '',
    'Template',
    'constructor',
    'toString',
    '__proto__',
    'hasOwnProperty',
  ])('%j 는 묶음 이름이 아니다', (value) => {
    expect(isSopLiveScenarioSet(value)).toBe(false);
  });

  /**
   * jest 는 타입을 지우므로 이 단언은 build 단계의 백엔드 타입체크 래칫(`tsconfig.json` 이 spec 을 포함한다)이 본다.
   * 묶음 타입이 `string` 으로 넓어지면 아래 지시어가 «쓰이지 않는 지시어»(TS2578)가 되어 래칫 오류 수가 늘어난다.
   */
  it('실제 모델 평가 인자의 묶음 타입은 목록의 이름만 받는다 (타입은 build 래칫이 본다)', () => {
    const template: SopEvalLiveArgs['scenarios'] = 'template';
    // @ts-expect-error — 목록에 없는 묶음 이름
    const other: SopEvalLiveArgs['scenarios'] = 'other';

    expect([template, other]).toEqual(['template', 'other']);
  });
});

describe('묶음 이름 목록의 의존', () => {
  it('인자 파서와 묶음 이름 목록은 픽스처 세계 모듈을 읽지 않는다', () => {
    expect(loadWithWorldsBlocked('./sop-eval-args')).toBeNull();
    expect(loadWithWorldsBlocked('./sop-eval-sets')).toBeNull();
  });

  it('세계를 고르는 실제 모델 평가 모듈은 같은 차단에 걸린다', () => {
    // 차단이 실제로 걸리는지 보는 대조군이다. 이 단언이 깨지면 위 시험도 아무것도 막지 못한다
    expect(loadWithWorldsBlocked('./sop-live-run')).toEqual(
      expect.objectContaining({
        message: expect.stringContaining('loaded') as string,
      }),
    );
  });
});
