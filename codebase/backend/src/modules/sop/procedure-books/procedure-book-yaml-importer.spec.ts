import { Worker } from 'node:worker_threads';
import {
  baselineThreadCpuMs,
  smallestThreadCpuMs,
} from '../../../shared/testing/thread-cpu';
import { definitionErrorText } from '../book/procedure-book-definition-messages';
import { MAX_DEFINITION_ERRORS } from '../book/procedure-book-error-limits';
import {
  importProcedureBookYaml,
  type ProcedureBookImportResult,
  type ProcedureBookYamlFile,
} from '../book/procedure-book-yaml';
import {
  PROCEDURE_BOOK_IMPORT_MAX_WAITING,
  PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS,
} from './procedure-book-import-limits';
import {
  ProcedureBookYamlImportFailedError,
  ProcedureBookYamlImportQueueFullError,
  ProcedureBookYamlImportTimeoutError,
  ProcedureBookYamlImporter,
} from './procedure-book-yaml-importer';

/**
 * 절차집 YAML 가져오기를 워커 스레드에서 돌리는 `ProcedureBookYamlImporter`.
 * 근거: NERV Task `CLE-T-11MVZX`(워커) · `CLE-T-17CZN9`(시간 상한 · 대기열) · `CLE-T-PC3KNN`(이벤트 루프 점검).
 * 실제 워커를 띄운다. 테스트에서는 워커가 `.ts` 진입 파일을 ts-node 로 읽는다.
 */

/** 가져오기 본문 한도(1MB). 최악 입력은 이 안에서 만든다. */
const BODY_LIMIT_BYTES = 1_000_000;
/** 본문 JSON 에서 파일 하나의 이름 · 내용 말고 차지하는 크기(따옴표 · 키 이름 · 쉼표)의 어림값. */
const FILE_JSON_OVERHEAD_BYTES = 24;
/** 이벤트 루프 점검의 같은 키 맵 크기. 판정을 켜고 다시 읽어서 요청 스레드라면 0.4초쯤 계산하는 크기다(M3 Pro 실측). */
const LOOP_PROBE_BYTES = 100_000;
/** 이벤트 루프 점검의 타이머 간격. */
const LOOP_TICK_MS = 10;
/** 요청 스레드에서 돌렸을 때 쓰는 CPU 시간이 이보다 짧으면 점검 입력이 너무 가벼워 의미가 없다. */
const LOOP_PROBE_MIN_INLINE_CPU_MS = 50;
/** 가져오는 동안 요청 스레드가 쓴 CPU 시간은 요청 스레드에서 돌렸을 때의 이 비율보다 작아야 한다. */
const LOOP_MAX_CPU_RATIO = 0.5;
/** 시간 상한이 주제가 아닌 테스트의 상한. 장비가 바빠서 워커가 늦게 떠도 상한에 걸리지 않게 넉넉히 잡는다. */
const RELAXED_TIME_LIMIT_MS = 120_000;
/** 시간 상한을 넘기는 테스트의 상한. */
const SHORT_TIME_LIMIT_MS = 300;
/**
 * 워커를 띄우는 훅과 테스트의 jest 제한 시간. 워커는 ts-node 로 TypeScript 를 불러오느라 첫 답까지 0.15초쯤 걸리고
 * 그다음 답은 1ms 안에 온다. CPU 를 다투는 프로세스 160개를 함께 돌리자 한 번 띄우는 테스트가 2.8~3.9초, 두 번 띄우는
 * 테스트가 5초를 넘겼다(M3 Pro 실측, NERV Task `CLE-T-6GW3RN`). 그래서 워커를 띄우는 자리에만 기본값 5초보다 길게 준다.
 */
const WORKER_START_TIMEOUT_MS = 60_000;
/**
 * 최악 입력 한 건의 시간 예산. 이 테스트에서만 쓰고 서버는 읽지 않는다(서버의 상한은 `PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS`).
 * 장비가 느리면 환경 변수로 늘린다. 실측값은 NERV Task `CLE-T-11MVZX` · `CLE-T-17CZN9` 본문에 있다.
 */
const BUDGET_MS = Number(
  process.env.TEST_PROCEDURE_BOOK_IMPORT_BUDGET_MS ?? 8_000,
);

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

/**
 * 같은 키가 한 번 되풀이되는 평평한 맵. 같은 키가 있으면 yaml 의 판정을 켜고 다시 읽어서 키 수의 제곱으로 느려진다.
 * e2e 는 크기가 정해진 `procedure-book.e2e-spec.ts` 의 `slowYaml` 을 쓴다.
 */
function duplicateKeyMap(maxBytes: number): ProcedureBookYamlFile[] {
  const { content } = fill(
    'formatVersion: 1\nx:\n',
    (index) => `  k${pad(index)}: 1\n`,
    maxBytes,
  );
  return [{ name: 'dup.yaml', content: `${content}  k000000: 2\n` }];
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

function failureOf(result: ProcedureBookImportResult) {
  if (result.ok) throw new Error('expected import errors');
  return result;
}

function errorsOf(result: ProcedureBookImportResult) {
  return failureOf(result).errors;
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

/** 시간 상한을 넉넉히 잡은 가져오기. 상한이 주제가 아닌 테스트가 쓴다. `limitMs` 를 바꾸면 그 뒤에 맡기는 건부터 쓴다. */
class RelaxedImporter extends ProcedureBookYamlImporter {
  limitMs = RELAXED_TIME_LIMIT_MS;

  protected override get timeLimitMs(): number {
    return this.limitMs;
  }
}

/** 처음 띄우는 워커만 `source` 로 바꾼다. 그다음부터는 진짜 워커다. 시간 상한은 처음 워커에만 `firstLimitMs` 를 쓴다. */
class FirstWorkerReplacedImporter extends ProcedureBookYamlImporter {
  created = 0;

  constructor(
    private readonly source: string,
    private readonly firstLimitMs = RELAXED_TIME_LIMIT_MS,
  ) {
    super();
  }

  // `created` 는 지금 몇 번째 워커를 쓰는지 알려 준다. 상한은 워커를 확보한 뒤에 읽는다.
  protected override get timeLimitMs(): number {
    return this.created <= 1 ? this.firstLimitMs : RELAXED_TIME_LIMIT_MS;
  }

  protected override createWorker(): Worker {
    this.created += 1;
    if (this.created === 1) return new Worker(this.source, { eval: true });
    return super.createWorker();
  }
}

/** 메시지를 받으면 쉬지 않고 돌아서 끝나지 않는 워커. */
const ENDLESS_WORKER =
  "require('node:worker_threads').parentPort.on('message', () => { for (;;) {} });";

describe('ProcedureBookYamlImporter', () => {
  let importer: ProcedureBookYamlImporter;

  // 여기 테스트는 워커를 죽이지 않아서 하나를 함께 쓴다. 테스트마다 띄우면 장비가 바쁠 때 5초 제한을 넘길 수 있다.
  beforeAll(async () => {
    importer = new RelaxedImporter();
    await importer.import([okFile]);
  }, WORKER_START_TIMEOUT_MS);

  afterAll(async () => {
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
    const files = duplicateKeyMap(LOOP_PROBE_BYTES);
    // 요청 스레드에서 계산했을 때의 CPU 시간이 기준이다.
    const inlineCpuMs = await baselineThreadCpuMs(() =>
      importProcedureBookYaml(files),
    );
    // 입력이 충분히 무거워야 이 테스트가 의미 있다.
    expect(inlineCpuMs).toBeGreaterThan(LOOP_PROBE_MIN_INLINE_CPU_MS);
    const limitMs = inlineCpuMs * LOOP_MAX_CPU_RATIO;

    let ticks = 0;
    const ticker = setInterval(() => {
      ticks += 1;
    }, LOOP_TICK_MS);
    try {
      // 워커를 기다리는 동안에도 요청 스레드에서 가비지 수집이 돌 수 있어서 한도를 넘으면 다시 잰다
      // (`shared/testing/thread-cpu.ts`). 요청 스레드에서 계산했다면 잴 때마다 기준과 비슷하게 든다.
      const importCpuMs = await smallestThreadCpuMs(async () => {
        const result = await importer.import(files);
        expect(errorsOf(result)).toEqual([
          expect.objectContaining(definitionErrorText('yaml-duplicate-key')),
        ]);
      }, limitMs);

      expect(importCpuMs).toBeLessThan(limitMs);
      // 요청 스레드가 결과를 기다리며 막혀 있었다면 타이머가 한 번도 돌지 못한다.
      expect(ticks).toBeGreaterThan(0);
    } finally {
      clearInterval(ticker);
    }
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

  it('모듈을 닫은 뒤 들어온 가져오기는 워커를 띄우지 않고 거절한다', async () => {
    const closed = new RelaxedImporter();
    const createWorker = jest.spyOn(
      closed as unknown as { createWorker: () => Worker },
      'createWorker',
    );
    await closed.onModuleDestroy();

    await expect(closed.import([okFile])).rejects.toBeInstanceOf(
      ProcedureBookYamlImportFailedError,
    );

    expect(createWorker).not.toHaveBeenCalled();
  });
});

describe('ProcedureBookYamlImporter — 처리하는 중에 워커를 버릴 때', () => {
  let importer: ProcedureBookYamlImporter;

  beforeEach(async () => {
    importer = new RelaxedImporter();
    await importer.import([okFile]);
  }, WORKER_START_TIMEOUT_MS);

  afterEach(async () => {
    await importer.onModuleDestroy();
  });

  it(
    '워커의 답을 읽을 수 없으면 처리하던 가져오기를 거절하고 기다리던 가져오기는 새 워커로 한다',
    async () => {
      const { worker } = importer as unknown as { worker: Worker };
      const running = expect(
        importer.import(needsMapWithErrors().files),
      ).rejects.toThrow('procedure book import worker reply unreadable: bad');
      const waiting = importer.import([okFile]);

      worker.emit('messageerror', new Error('bad'));

      await running;
      await expect(waiting).resolves.toStrictEqual(
        importProcedureBookYaml([okFile]),
      );
    },
    WORKER_START_TIMEOUT_MS,
  );

  it('모듈을 닫으면 처리하던 가져오기와 기다리던 가져오기를 모두 거절한다', async () => {
    const running = expect(
      importer.import(needsMapWithErrors().files),
    ).rejects.toThrow('procedure book import worker stopped');
    const waiting = expect(importer.import([okFile])).rejects.toThrow(
      'procedure book import worker stopped',
    );

    await importer.onModuleDestroy();

    await running;
    await waiting;
  });
});

describe('ProcedureBookYamlImporter — 워커가 죽을 때', () => {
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
    '%s 처리하던 가져오기만 거절하고 기다리던 가져오기는 새 워커로 한다',
    async (_label, crash, message) => {
      const importer = new FirstWorkerReplacedImporter(crash);
      try {
        // 거절 단언을 먼저 걸어서 처리하지 않은 거절이 되지 않게 한다.
        const running = expect(importer.import([okFile])).rejects.toThrow(
          new ProcedureBookYamlImportFailedError(message),
        );
        const waiting = importer.import([brokenFile]);

        await running;
        await expect(waiting).resolves.toStrictEqual(
          importProcedureBookYaml([brokenFile]),
        );
        expect(importer.created).toBe(2);
      } finally {
        await importer.onModuleDestroy();
      }
    },
    WORKER_START_TIMEOUT_MS,
  );

  it(
    '워커를 띄우지 못하면 그 가져오기만 거절하고 다음 가져오기는 다시 띄운다',
    async () => {
      const importer = new RelaxedImporter();
      jest
        .spyOn(
          importer as unknown as { createWorker: () => Worker },
          'createWorker',
        )
        .mockImplementationOnce(() => {
          throw new Error('no thread');
        });
      try {
        await expect(importer.import([okFile])).rejects.toThrow('no thread');
        await expect(importer.import([okFile])).resolves.toStrictEqual(
          importProcedureBookYaml([okFile]),
        );
      } finally {
        await importer.onModuleDestroy();
      }
    },
    WORKER_START_TIMEOUT_MS,
  );
});

describe('ProcedureBookYamlImporter — 시간 상한과 대기열', () => {
  it('한 건은 10초까지 처리하고 4건까지 기다린다 (REQ-SOPBOOK-048 · 049)', () => {
    expect(PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS).toBe(10_000);
    expect(PROCEDURE_BOOK_IMPORT_MAX_WAITING).toBe(4);
  });

  it(
    '끝나지 않는 가져오기는 시간 상한에서 거절하고 기다리던 가져오기는 새 워커가 온 순서대로 처리한다',
    async () => {
      const importer = new FirstWorkerReplacedImporter(
        ENDLESS_WORKER,
        SHORT_TIME_LIMIT_MS,
      );
      const finished: string[] = [];
      try {
        const overdue = expect(
          importer.import([okFile]),
        ).rejects.toBeInstanceOf(ProcedureBookYamlImportTimeoutError);
        const waiting = [okFile, brokenFile, agentDemoFile].map((file) =>
          importer.import([file]).then((result) => {
            finished.push(file.name);
            return result;
          }),
        );

        await overdue;
        await expect(Promise.all(waiting)).resolves.toStrictEqual([
          importProcedureBookYaml([okFile]),
          importProcedureBookYaml([brokenFile]),
          importProcedureBookYaml([agentDemoFile]),
        ]);
        expect(finished).toEqual([
          okFile.name,
          brokenFile.name,
          agentDemoFile.name,
        ]);
        expect(importer.created).toBe(2);
      } finally {
        await importer.onModuleDestroy();
      }
    },
    WORKER_START_TIMEOUT_MS,
  );

  it('같은 키가 되풀이되는 큰 맵은 시간 상한에서 끊긴다', async () => {
    // 상한이 없으면 수십 초가 걸리는 입력이다.
    const importer = new RelaxedImporter();
    try {
      await importer.import([okFile]); // 워커 시작 시간은 상한에 넣지 않는다
      importer.limitMs = SHORT_TIME_LIMIT_MS;

      await expect(
        importWithin(importer, duplicateKeyMap(BODY_LIMIT_BYTES), BUDGET_MS),
      ).rejects.toBeInstanceOf(ProcedureBookYamlImportTimeoutError);
    } finally {
      await importer.onModuleDestroy();
    }
  }, 30_000);

  it(
    '기다리는 가져오기가 한도만큼 있으면 새 가져오기를 바로 거절하고 받아 둔 가져오기는 처리한다',
    async () => {
      const importer = new FirstWorkerReplacedImporter(
        ENDLESS_WORKER,
        SHORT_TIME_LIMIT_MS,
      );
      try {
        const overdue = expect(
          importer.import([okFile]),
        ).rejects.toBeInstanceOf(ProcedureBookYamlImportTimeoutError);
        const waiting = Array.from(
          { length: PROCEDURE_BOOK_IMPORT_MAX_WAITING },
          () => importer.import([okFile]),
        );

        await expect(importer.import([okFile])).rejects.toBeInstanceOf(
          ProcedureBookYamlImportQueueFullError,
        );

        await overdue;
        await expect(Promise.all(waiting)).resolves.toStrictEqual(
          waiting.map(() => importProcedureBookYaml([okFile])),
        );
        // 자리가 나면 다시 받는다.
        await expect(importer.import([okFile])).resolves.toStrictEqual(
          importProcedureBookYaml([okFile]),
        );
      } finally {
        await importer.onModuleDestroy();
      }
    },
    WORKER_START_TIMEOUT_MS,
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
 * 같은 키가 되풀이되는 큰 맵(1MB 약 29초)은 빨라지지 않았다. 위 「시간 상한과 대기열」 에서 상한이 끊는지 본다.
 * 작은 파일 · 별칭 폭탄은 고치기 전에도 빨랐다. 파일 수에 제곱으로 늘거나 별칭을 펼치는 회귀를 막으려고 둔다.
 */
describe('ProcedureBookYamlImporter — 최악 입력 시간 예산', () => {
  let importer: ProcedureBookYamlImporter;

  // 테스트마다 워커를 새로 띄운다. 예산을 넘긴 가져오기가 워커를 계속 잡고 있어도 다음 테스트에 번지지 않는다.
  beforeEach(async () => {
    importer = new RelaxedImporter();
    await importer.import([okFile]); // 워커 시작 시간은 예산에 넣지 않는다
  }, WORKER_START_TIMEOUT_MS);

  afterEach(async () => {
    await importer.onModuleDestroy();
  });

  it('needs 맵 항목마다 구조 에러가 있는 큰 파일', async () => {
    const { files, count } = needsMapWithErrors();
    expect(count).toBeGreaterThan(30_000);

    const { result } = await importWithin(importer, files, BUDGET_MS);

    // 항목마다 필수 키 누락과 모르는 키 두 건이다. 앞에서부터 한도까지만 싣고 수는 모두 센다.
    const { errors, totalErrors, totalErrorsExact } = failureOf(result);
    expect(errors).toHaveLength(MAX_DEFINITION_ERRORS);
    expect(totalErrors).toBeGreaterThan(2 * count);
    expect(totalErrorsExact).toBe(true);
    // 머리글 다섯 줄 뒤에 항목이 두 줄씩 온다. 항목 하나가 두 줄 · 두 건이라 마지막에 실은 에러의 줄은 머리글 줄 수에 실은
    // 건수를 더한 값이다.
    const headLines = 5;
    const lines = errors.map((error) => error.line);
    expect(lines).not.toContain(undefined);
    expect(Math.max(...lines.map(Number))).toBe(
      headLines + MAX_DEFINITION_ERRORS,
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

    const { errors, totalErrors } = failureOf(result);
    expect(errors).toHaveLength(MAX_DEFINITION_ERRORS);
    expect(totalErrors).toBe(files.length);
  }, 30_000);

  it('별칭 폭탄', async () => {
    const { result } = await importWithin(importer, aliasBomb(), BUDGET_MS);

    expect(errorsOf(result).length).toBeGreaterThan(0);
  }, 30_000);
});
