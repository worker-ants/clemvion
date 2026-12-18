import { Worker } from 'node:worker_threads';
import {
  importProcedureBookYaml,
  type ProcedureBookImportResult,
  type ProcedureBookYamlFile,
} from '../book/procedure-book-yaml';
import {
  ProcedureBookYamlImportFailedError,
  ProcedureBookYamlImporter,
} from './procedure-book-yaml-importer';

/**
 * 절차집 YAML 가져오기를 워커 스레드에서 돌리는 `ProcedureBookYamlImporter`. 근거: NERV Task `CLE-T-11MVZX`.
 * 실제 워커를 띄운다. 테스트에서는 워커가 `.ts` 진입 파일을 ts-node 로 읽는다.
 */

/** 가져오기 본문 한도(1MB). 최악 입력은 이 안에서 만든다. */
const BODY_LIMIT_BYTES = 1_000_000;
/** 본문 JSON 에서 파일 하나의 이름 · 내용 말고 차지하는 크기(따옴표 · 키 이름 · 쉼표)의 어림값. */
const FILE_JSON_OVERHEAD_BYTES = 24;
/** 이벤트 루프 점검의 같은 키 맵 크기. 판정을 켜고 다시 읽어서 1초 넘게 걸리게 하는 크기다. */
const LOOP_PROBE_BYTES = 280_000;
/** 이벤트 루프 점검의 타이머 간격. */
const LOOP_TICK_MS = 10;
/** 요청 스레드에서 돌렸을 때 이 시간보다 짧으면 점검 입력이 너무 가벼워 의미가 없다. */
const LOOP_PROBE_MIN_INLINE_MS = 100;
/** 최대 타이머 간격이 요청 스레드로 돌렸을 때 걸리는 시간의 이 비율보다 작아야 한다. */
const LOOP_MAX_GAP_RATIO = 0.5;
/** 타이머가 돌아야 하는 횟수의 하한 비율(이상적인 횟수 대비). */
const LOOP_MIN_TICK_RATIO = 0.25;
/** 최악 입력 한 건의 시간 예산. CI 가 느리면 환경 변수로 늘린다. 실측값은 NERV Task `CLE-T-11MVZX` 본문에 있다. */
const BUDGET_MS = Number(process.env.PROCEDURE_BOOK_IMPORT_BUDGET_MS ?? 8_000);

const pad = (index: number) => String(index).padStart(6, '0');

/** `head` 뒤에 `item(i)` 를 이어 붙여 `maxBytes` 를 넘지 않는 YAML 을 만든다. 가져오기 본문 한도(1MB) 안의 최악 입력을 만든다. */
function fill(
  head: string,
  item: (index: number) => string,
  maxBytes = BODY_LIMIT_BYTES,
): { content: string; count: number } {
  const parts = [head];
  let bytes = head.length;
  let count = 0;
  for (;;) {
    const next = item(count);
    if (bytes + next.length > maxBytes) break;
    parts.push(next);
    bytes += next.length;
    count += 1;
  }
  return { content: parts.join(''), count };
}

/** 한 절차의 needs 맵에 항목이 3만 개 남짓이고 항목마다 모르는 키가 있다. 에러가 항목 수의 두 배쯤 나온다. */
function needsMapWithErrors(): {
  files: ProcedureBookYamlFile[];
  count: number;
} {
  const { content, count } = fill(
    'formatVersion: 1\nprocedures:\n  - id: p1\n    goal: g\n    needs:\n',
    (index) => `      n${pad(index)}:\n        bogus: 1\n`,
  );
  return { files: [{ name: 'book.yaml', content }], count };
}

/** 키가 7만 개 남짓인 평평한 맵 하나. 같은 키는 없고 모르는 최상위 키라 구조 에러 한 건이다. */
function flatMap(): { files: ProcedureBookYamlFile[]; count: number } {
  const { content, count } = fill(
    'formatVersion: 1\nx:\n',
    (index) => `  k${pad(index)}: 1\n`,
  );
  return { files: [{ name: 'book.yaml', content }], count };
}

/** 작은 파일 수만 개. 파일마다 다른 모르는 최상위 키라 파일마다 구조 에러 한 건이다. */
function manySmallFiles(): ProcedureBookYamlFile[] {
  const files: ProcedureBookYamlFile[] = [];
  let bytes = 0;
  for (let index = 0; bytes < BODY_LIMIT_BYTES; index += 1) {
    const file = {
      name: `f${pad(index)}.yaml`,
      content: `k${pad(index)}: 1\n`,
    };
    files.push(file);
    // 본문 JSON 에서 파일 하나가 차지하는 크기와 비슷하게 센다.
    bytes += file.name.length + file.content.length + FILE_JSON_OVERHEAD_BYTES;
  }
  return files;
}

/** 별칭 90개를 9단계로 겹친 파일. 펼치면 값이 10억 개다. */
function aliasBomb(): ProcedureBookYamlFile[] {
  const lines = ['a0: &a0 [x, x, x, x, x, x, x, x, x, x]'];
  for (let level = 1; level <= 9; level += 1) {
    const refs = Array.from({ length: 10 }, () => `*a${level - 1}`).join(', ');
    lines.push(`a${level}: &a${level} [${refs}]`);
  }
  return [
    {
      name: 'bomb.yaml',
      content: `formatVersion: 1\nguides: []\nbomb:\n${lines.map((line) => `  ${line}`).join('\n')}\n`,
    },
  ];
}

/** `budgetMs` 안에 끝나지 않으면 실패한다. 워커에서 돌므로 가져오기가 끝나지 않아도 타이머가 돈다. */
async function importWithin(
  importer: ProcedureBookYamlImporter,
  files: readonly ProcedureBookYamlFile[],
  budgetMs: number,
): Promise<{ result: ProcedureBookImportResult; elapsedMs: number }> {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`import did not finish within ${budgetMs}ms`)),
      budgetMs,
    );
  });
  try {
    const result = await Promise.race([importer.import(files), timeout]);
    return { result, elapsedMs: performance.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

function errorsOf(result: ProcedureBookImportResult) {
  if (result.ok) throw new Error('expected import errors');
  return result.errors;
}

const okFile: ProcedureBookYamlFile = {
  name: 'book.yaml',
  content: [
    'formatVersion: 1',
    'procedures:',
    '  - id: p.return',
    '    label: 반품',
    'guides:',
    '  - { id: kb.return, title: 반품, body: 14일 }',
    '',
  ].join('\n'),
};

const agentDemoFile: ProcedureBookYamlFile = {
  name: 'knowledge.yaml',
  content: ['knowledge:', '  - { id: k.a, title: A, body: a }', ''].join('\n'),
};

const brokenFile: ProcedureBookYamlFile = {
  name: 'broken.yaml',
  content: ['formatVersion: 1', 'procedures: [', '  { id: p'].join('\n'),
};

const duplicateKeyFile: ProcedureBookYamlFile = {
  name: 'dup.yaml',
  content: ['formatVersion: 1', 'tools: []', 'tools: []', ''].join('\n'),
};

const structureErrorFile: ProcedureBookYamlFile = {
  name: 'needs.yaml',
  content: [
    'formatVersion: 1',
    'procedures:',
    '  - id: p1',
    '    goal: g',
    '    needs:',
    '      a: { bogus: 1 }',
    '      b: { bogus: 2 }',
    '',
  ].join('\n'),
};

describe('ProcedureBookYamlImporter', () => {
  let importer: ProcedureBookYamlImporter;

  beforeEach(() => {
    importer = new ProcedureBookYamlImporter();
  });

  afterEach(async () => {
    await importer.onModuleDestroy();
  });

  it.each([
    ['clemvion 형식', [okFile]],
    ['agent-demo 형식', [agentDemoFile]],
    ['YAML 문법 오류', [brokenFile]],
    ['한 맵 안의 같은 키', [duplicateKeyFile]],
    ['구조 에러 여러 건', [structureErrorFile]],
    ['여러 파일의 같은 최상위 키', [okFile, { ...okFile, name: 'again.yaml' }]],
  ])('%s 는 요청 스레드에서 가져온 결과와 같다', async (_label, files) => {
    const expected = importProcedureBookYaml(files);

    await expect(importer.import(files)).resolves.toStrictEqual(expected);
  });

  it('동시에 맡긴 가져오기는 각자의 결과를 받는다', async () => {
    const inputs = [
      [okFile],
      [brokenFile],
      [agentDemoFile],
      [duplicateKeyFile],
    ];

    const results = await Promise.all(
      inputs.map((files) => importer.import(files)),
    );

    expect(results).toStrictEqual(
      inputs.map((files) => importProcedureBookYaml(files)),
    );
  });

  it('가져오는 동안 요청 스레드의 이벤트 루프를 잡지 않는다', async () => {
    // 같은 키가 있는 큰 맵은 yaml 의 같은 키 판정을 켜고 다시 읽어서 1초 넘게 걸린다(M3 Pro 실측 약 1.7초).
    const { content } = fill(
      'formatVersion: 1\nx:\n',
      (index) => `  k${pad(index)}: 1\n`,
      LOOP_PROBE_BYTES,
    );
    const files = [{ name: 'dup.yaml', content: `${content}  k000000: 2\n` }];
    await importer.import([okFile]); // 워커를 미리 띄운다
    // 같은 입력을 요청 스레드에서 돌린 시간이 기준이다. 장비 속도에 따라 같이 변한다.
    const inlineStarted = performance.now();
    importProcedureBookYaml(files);
    const inlineMs = performance.now() - inlineStarted;

    let last = performance.now();
    let maxGapMs = 0;
    let ticks = 0;
    const ticker = setInterval(() => {
      const now = performance.now();
      maxGapMs = Math.max(maxGapMs, now - last);
      last = now;
      ticks += 1;
    }, LOOP_TICK_MS);
    const started = performance.now();
    try {
      const result = await importer.import(files);
      // 마지막 틱 뒤의 간격도 센다. 가져오기가 요청 스레드를 잡고 끝나면 타이머가 한 번도 돌지 못해서다.
      maxGapMs = Math.max(maxGapMs, performance.now() - last);
      expect(errorsOf(result)).toEqual([
        expect.objectContaining({ message: '같은 키가 두 번 나옵니다' }),
      ]);
    } finally {
      clearInterval(ticker);
    }
    const elapsedMs = performance.now() - started;

    // 입력이 충분히 무거워야 이 테스트가 의미 있다. 요청 스레드에서 돌렸다면 그동안 타이머가 멈춘다.
    expect(inlineMs).toBeGreaterThan(LOOP_PROBE_MIN_INLINE_MS);
    expect(ticks).toBeGreaterThan(
      (elapsedMs / LOOP_TICK_MS) * LOOP_MIN_TICK_RATIO,
    );
    expect(maxGapMs).toBeLessThan(inlineMs * LOOP_MAX_GAP_RATIO);
  }, 60_000);

  it('가져오기가 예외를 던지면 그 가져오기만 거절하고 워커는 계속 쓴다', async () => {
    const invalid = [
      { name: 'a.yaml', content: undefined as unknown as string },
    ];

    await expect(importer.import(invalid)).rejects.toBeInstanceOf(
      ProcedureBookYamlImportFailedError,
    );
    await expect(importer.import([okFile])).resolves.toStrictEqual(
      importProcedureBookYaml([okFile]),
    );
  });

  it('워커로 보낼 수 없는 값이 들어 있으면 그 가져오기만 거절하고 워커는 계속 쓴다', async () => {
    const unclonable = [
      { name: 'a.yaml', content: (() => 'x') as unknown as string },
    ];

    await expect(importer.import(unclonable)).rejects.toThrow();
    await expect(importer.import([okFile])).resolves.toStrictEqual(
      importProcedureBookYaml([okFile]),
    );
  });

  it('워커의 답을 읽을 수 없으면 맡긴 가져오기를 모두 거절하고 다음 가져오기는 새 워커로 한다', async () => {
    await importer.import([okFile]);
    const slot = (importer as unknown as { slot: { worker: Worker } }).slot;
    const pending = expect(
      importer.import(needsMapWithErrors().files),
    ).rejects.toThrow('procedure book import worker reply unreadable: bad');

    slot.worker.emit('messageerror', new Error('bad'));

    await pending;
    await expect(importer.import([okFile])).resolves.toStrictEqual(
      importProcedureBookYaml([okFile]),
    );
  });

  it('모듈을 닫으면 워커를 끝내고 기다리던 가져오기를 거절한다', async () => {
    await importer.import([okFile]);
    const pending = expect(
      importer.import(needsMapWithErrors().files),
    ).rejects.toThrow('procedure book import worker stopped');

    await importer.onModuleDestroy();

    await pending;
  });
});

describe('ProcedureBookYamlImporter — 워커가 죽을 때', () => {
  /** 처음 띄우는 워커만 `crash` 로 바꾼다. 그다음부터는 진짜 워커다. */
  class CrashOnceImporter extends ProcedureBookYamlImporter {
    created = 0;

    constructor(private readonly crash: string) {
      super();
    }

    protected override createWorker(): Worker {
      this.created += 1;
      if (this.created === 1) return new Worker(this.crash, { eval: true });
      return super.createWorker();
    }
  }

  it.each([
    [
      '메시지를 받다가 예외로 죽으면',
      "require('node:worker_threads').parentPort.on('message', () => { throw new Error('boom'); });",
      'procedure book import worker failed: boom',
    ],
    [
      '메시지를 받다가 끝나 버리면',
      "require('node:worker_threads').parentPort.on('message', () => process.exit(3));",
      'procedure book import worker exited with code 3',
    ],
  ])(
    '%s 그 워커에 맡긴 가져오기를 모두 거절하고 다음 가져오기는 새 워커로 한다',
    async (_label, crash, message) => {
      const importer = new CrashOnceImporter(crash);
      try {
        // 두 가져오기가 같은 워커에 맡겨진다. 거절 단언을 먼저 걸어서 처리하지 않은 거절이 되지 않게 한다.
        const first = expect(importer.import([okFile])).rejects.toThrow(
          message,
        );
        const second = expect(
          importer.import([brokenFile]),
        ).rejects.toBeInstanceOf(ProcedureBookYamlImportFailedError);

        await first;
        await second;
        await expect(importer.import([okFile])).resolves.toStrictEqual(
          importProcedureBookYaml([okFile]),
        );
        expect(importer.created).toBe(2);
      } finally {
        await importer.onModuleDestroy();
      }
    },
  );
});

/**
 * 최악 입력의 시간 예산. 본문 한도(1MB) 안에서 만들 수 있는 입력이다. 워커에서 돌므로 끝나지 않는 가져오기도 예산에서 끊긴다.
 * 예산은 CI 가 느려도 흔들리지 않게 넉넉히 잡고 고치기 전 시간보다는 작게 잡았다(M3 Pro, Node 26 실측).
 *
 * | 입력 | 고치기 전 | 고친 뒤 | 예산 |
 * | --- | --- | --- | --- |
 * | needs 맵 3만 개, 항목마다 구조 에러 | 약 21초 | 약 0.5초 | 8초 |
 * | 키 7만 개 평평한 맵 | 약 22초 | 약 0.4초 | 8초 |
 * | 작은 파일 2만여 개 | 약 0.2초 | 약 0.2초 | 8초 |
 * | 별칭 폭탄(별칭 90개, 펼치면 값 10억 개) | 약 0.02초 | 약 0.02초 | 8초 |
 *
 * 작은 파일 · 별칭 폭탄은 고치기 전에도 빨랐다. 파일 수에 제곱으로 늘거나 별칭을 펼치는 회귀를 막으려고 둔다.
 */
describe('ProcedureBookYamlImporter — 최악 입력 시간 예산', () => {
  let importer: ProcedureBookYamlImporter;

  // 테스트마다 워커를 새로 띄운다. 예산을 넘긴 가져오기가 워커를 계속 잡고 있어도 다음 테스트에 번지지 않는다.
  beforeEach(async () => {
    importer = new ProcedureBookYamlImporter();
    await importer.import([okFile]); // 워커 시작 시간은 예산에 넣지 않는다
  }, 60_000);

  afterEach(async () => {
    await importer.onModuleDestroy();
  });

  it('needs 맵 항목마다 구조 에러가 있는 큰 파일', async () => {
    const { files, count } = needsMapWithErrors();
    expect(count).toBeGreaterThan(30_000);

    const { result } = await importWithin(importer, files, BUDGET_MS);

    // 항목마다 필수 키 누락과 모르는 키 두 건이고, 위치는 파일 끝까지 간다.
    const errors = errorsOf(result);
    expect(errors.length).toBeGreaterThan(2 * count);
    expect(Math.max(...errors.map((error) => error.line ?? 0))).toBeGreaterThan(
      2 * count,
    );
  }, 30_000);

  it('키가 많은 평평한 맵 하나', async () => {
    const { files, count } = flatMap();
    expect(count).toBeGreaterThan(70_000);

    const { result } = await importWithin(importer, files, BUDGET_MS);

    expect(errorsOf(result)).toEqual([
      expect.objectContaining({ file: 'book.yaml', line: 2, path: 'x' }),
    ]);
  }, 30_000);

  it('작은 파일 수만 개', async () => {
    const files = manySmallFiles();
    expect(files.length).toBeGreaterThan(20_000);

    const { result } = await importWithin(importer, files, BUDGET_MS);

    expect(errorsOf(result)).toHaveLength(files.length);
  }, 30_000);

  it('별칭 폭탄', async () => {
    const { result } = await importWithin(importer, aliasBomb(), BUDGET_MS);

    expect(errorsOf(result).length).toBeGreaterThan(0);
  }, 30_000);
});
