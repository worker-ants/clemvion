import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type {
  ProcedureBookImportResult,
  ProcedureBookYamlFile,
} from '../book/procedure-book-yaml';
import {
  PROCEDURE_BOOK_IMPORT_MAX_WAITING,
  PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS,
} from './procedure-book-import-limits';
import type {
  ProcedureBookYamlImportReply,
  ProcedureBookYamlImportRequest,
} from './procedure-book-yaml-import.protocol';

/** 워커가 죽었거나, 가져오기가 예외를 던졌거나, 모듈을 닫은 뒤일 때 낸다. 요청은 500 으로 끝난다. */
export class ProcedureBookYamlImportFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProcedureBookYamlImportFailedError';
  }
}

/** 처리 시간이 상한을 넘어 멈춘 가져오기에 낸다. */
export class ProcedureBookYamlImportTimeoutError extends Error {
  constructor(limitMs: number) {
    super(`procedure book import did not finish within ${limitMs}ms`);
    this.name = 'ProcedureBookYamlImportTimeoutError';
  }
}

/** 기다리는 가져오기가 한도만큼 있어서 받지 않은 가져오기에 낸다. */
export class ProcedureBookYamlImportQueueFullError extends Error {
  constructor(maxWaiting: number) {
    super(`procedure book import queue is full (${maxWaiting} waiting)`);
    this.name = 'ProcedureBookYamlImportQueueFullError';
  }
}

interface ImportJob {
  id: number;
  files: readonly ProcedureBookYamlFile[];
  resolve: (result: ProcedureBookImportResult) => void;
  reject: (error: Error) => void;
}

/** 워커가 처리하고 있는 가져오기와 그 시간 상한 타이머. */
interface RunningImport {
  job: ImportJob;
  deadline: NodeJS.Timeout;
}

const WORKER_ENTRY = 'procedure-book-yaml-import.worker';

/**
 * 절차집 YAML 가져오기(`importProcedureBookYaml`)를 워커 스레드에서 돌린다. 파싱 · 병합 · 정규화는 중간에 쉬지
 * 않는 계산이라 요청 스레드에서 돌리면 그동안 다른 요청이 멈춘다. 1MB 파일은 길면 0.6초쯤, 같은 키가 되풀이되는
 * 맵은 수십 초가 걸린다(NERV Task `CLE-T-11MVZX` · `CLE-T-17CZN9` 의 실측).
 *
 * - 워커는 하나다. 처음 가져올 때 띄우고 가져오기를 한 건씩만 보낸다. 나머지는 요청 스레드의 대기열에서 온 순서대로 기다린다.
 * - 한 건이 `PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS` 를 넘기면 워커를 멈추고 그 한 건만 거절한다.
 * - 기다리는 가져오기가 `PROCEDURE_BOOK_IMPORT_MAX_WAITING` 건이면 새 가져오기를 받지 않고 바로 거절한다.
 * - 워커가 죽으면 처리하던 한 건만 거절한다. 기다리던 가져오기는 새 워커가 이어서 처리한다.
 * - 처리할 가져오기가 없으면 워커가 프로세스 종료를 막지 않는다(`unref`).
 * - 결과는 요청 스레드에서 가져온 것과 같다. 워커와 주고받는 값은 구조화 복제로 옮긴다.
 */
@Injectable()
export class ProcedureBookYamlImporter implements OnModuleDestroy {
  private readonly logger = new Logger(ProcedureBookYamlImporter.name);
  private readonly waiting: ImportJob[] = [];
  private worker: Worker | null = null;
  private running: RunningImport | null = null;
  private closed = false;
  private nextId = 1;

  import(
    files: readonly ProcedureBookYamlFile[],
  ): Promise<ProcedureBookImportResult> {
    if (this.closed) return Promise.reject(stoppedError());
    if (
      this.running !== null &&
      this.waiting.length >= PROCEDURE_BOOK_IMPORT_MAX_WAITING
    ) {
      return Promise.reject(
        new ProcedureBookYamlImportQueueFullError(
          PROCEDURE_BOOK_IMPORT_MAX_WAITING,
        ),
      );
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<ProcedureBookImportResult>((resolve, reject) => {
      this.waiting.push({ id, files, resolve, reject });
      this.startNext();
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    const worker = this.worker;
    this.worker = null;
    const unfinished = [this.takeRunning(), ...this.waiting.splice(0)];
    for (const job of unfinished) job?.reject(stoppedError());
    await worker?.terminate();
  }

  /**
   * 가져오기 한 건의 시간 상한. 워커를 확보한 뒤 한 건을 맡길 때 읽는다. 값은 스펙이 정해서 설정으로 열지 않는다.
   * 테스트만 재정의한다.
   */
  protected get timeLimitMs(): number {
    return PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS;
  }

  /**
   * 워커를 띄운다. 빌드 산출물에서는 `.js` 진입 파일을 쓴다. ts-jest 로 도는 테스트에서는 이 파일이 `.ts` 라서
   * `.ts` 진입 파일을 ts-node 로 읽는다. 테스트가 죽거나 끝나지 않는 워커를 넣으려고 바꿔 쓴다.
   */
  protected createWorker(): Worker {
    if (__filename.endsWith('.ts')) {
      return new Worker(join(__dirname, `${WORKER_ENTRY}.ts`), {
        execArgv: ['--require', 'ts-node/register/transpile-only'],
      });
    }
    return new Worker(join(__dirname, `${WORKER_ENTRY}.js`));
  }

  /** 처리 중인 가져오기가 없으면 대기열 맨 앞의 한 건을 워커에 보낸다. 보내지 못한 건은 거절하고 다음 건으로 넘어간다. */
  private startNext(): void {
    while (this.running === null) {
      const job = this.waiting.shift();
      if (job === undefined) {
        this.worker?.unref();
        return;
      }
      try {
        const worker = this.ensureWorker();
        const request: ProcedureBookYamlImportRequest = {
          id: job.id,
          files: job.files,
        };
        worker.postMessage(request);
        worker.ref();
        this.running = {
          job,
          deadline: setTimeout(
            () => this.stopOverdue(worker),
            this.timeLimitMs,
          ),
        };
      } catch (err) {
        job.reject(err instanceof Error ? err : new Error(errorMessage(err)));
      }
    }
  }

  private ensureWorker(): Worker {
    if (this.worker !== null) return this.worker;
    const worker = this.createWorker();
    worker.on('message', (reply: ProcedureBookYamlImportReply) =>
      this.settle(worker, reply),
    );
    worker.on('messageerror', (err) => {
      this.loseWorker(
        worker,
        `procedure book import worker reply unreadable: ${err.message}`,
      );
      void worker.terminate();
    });
    worker.on('error', (err: unknown) =>
      this.loseWorker(
        worker,
        `procedure book import worker failed: ${errorMessage(err)}`,
      ),
    );
    worker.on('exit', (code) =>
      this.loseWorker(
        worker,
        `procedure book import worker exited with code ${code}`,
      ),
    );
    this.worker = worker;
    return worker;
  }

  /** 워커의 답으로 처리 중이던 가져오기를 끝내고 다음 건을 보낸다. */
  private settle(worker: Worker, reply: ProcedureBookYamlImportReply): void {
    if (this.worker !== worker || this.running?.job.id !== reply.id) return;
    const job = this.takeRunning();
    if ('error' in reply) {
      job?.reject(
        new ProcedureBookYamlImportFailedError(
          `procedure book import failed: ${reply.error}`,
        ),
      );
    } else {
      job?.resolve(reply.result);
    }
    this.startNext();
  }

  /** 시간 상한을 넘긴 가져오기를 거절하고 워커를 멈춘다. 계산이 쉬지 않아서 워커를 끝내는 것 말고는 멈출 방법이 없다. */
  private stopOverdue(worker: Worker): void {
    if (this.worker !== worker) return;
    this.logger.warn(
      `procedure book import stopped after ${this.timeLimitMs}ms`,
    );
    this.worker = null;
    this.takeRunning()?.reject(
      new ProcedureBookYamlImportTimeoutError(this.timeLimitMs),
    );
    void worker.terminate();
    this.startNext();
  }

  /** 죽었거나 답을 읽을 수 없는 워커를 버린다. 처리하던 한 건만 거절하고 기다리던 건은 새 워커로 이어 간다. */
  private loseWorker(worker: Worker, message: string): void {
    // 우리가 멈춘 워커의 `exit` 와 `error` 뒤에 따라오는 `exit` 는 이미 처리했다.
    if (this.worker !== worker) return;
    this.logger.error(message);
    this.worker = null;
    this.takeRunning()?.reject(new ProcedureBookYamlImportFailedError(message));
    this.startNext();
  }

  /** 처리 중인 가져오기를 비우고 시간 상한 타이머를 끈다. */
  private takeRunning(): ImportJob | undefined {
    const running = this.running;
    this.running = null;
    if (running === null) return undefined;
    clearTimeout(running.deadline);
    return running.job;
  }
}

function stoppedError(): ProcedureBookYamlImportFailedError {
  return new ProcedureBookYamlImportFailedError(
    'procedure book import worker stopped',
  );
}

/**
 * 워커가 보낸 에러의 문구. 스레드를 건너온 에러는 복원한 객체라 `isNativeError` 가 거짓이고, 테스트 realm 에서는
 * `instanceof Error` 도 거짓이다. 그래서 `message` 문자열이 있는지로 본다.
 */
function errorMessage(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const { message } = err;
    if (typeof message === 'string') return message;
  }
  return String(err);
}
