import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type {
  ProcedureBookImportResult,
  ProcedureBookYamlFile,
} from '../book/procedure-book-yaml';

/** 워커에 보내는 가져오기 요청. */
export interface ProcedureBookYamlImportRequest {
  id: number;
  files: readonly ProcedureBookYamlFile[];
}

/** 워커가 돌려주는 답. 가져오기가 예외를 던지면 `error` 에 메시지를 담는다. */
export type ProcedureBookYamlImportReply =
  | { id: number; result: ProcedureBookImportResult }
  | { id: number; error: string };

/** 워커가 죽었거나 가져오기가 예외를 던졌을 때 낸다. 요청은 500 으로 끝난다. */
export class ProcedureBookYamlImportFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProcedureBookYamlImportFailedError';
  }
}

interface PendingImport {
  resolve: (result: ProcedureBookImportResult) => void;
  reject: (error: Error) => void;
}

/** 띄운 워커 하나와 그 워커에 맡긴 가져오기들. */
interface WorkerSlot {
  worker: Worker;
  pending: Map<number, PendingImport>;
}

const WORKER_ENTRY = 'procedure-book-yaml-import.worker';

/**
 * 절차집 YAML 가져오기(`importProcedureBookYaml`)를 워커 스레드에서 돌린다. 1MB 파일의 파싱 · 병합 · 정규화가
 * 수백 ms 걸려서 요청 스레드에서 돌리면 그동안 다른 요청이 멈춘다(NERV Task `CLE-T-11MVZX`).
 *
 * - 워커는 하나다. 처음 가져올 때 띄우고 맡긴 순서대로 하나씩 처리한다.
 * - 맡긴 가져오기가 없으면 워커가 프로세스 종료를 막지 않는다(`unref`).
 * - 워커가 죽으면 그 워커에 맡긴 가져오기를 모두 거절하고 다음 가져오기 때 새로 띄운다.
 * - 결과는 요청 스레드에서 가져온 것과 같다. 워커와 주고받는 값은 구조화 복제로 옮긴다.
 */
@Injectable()
export class ProcedureBookYamlImporter implements OnModuleDestroy {
  private readonly logger = new Logger(ProcedureBookYamlImporter.name);
  private slot: WorkerSlot | null = null;
  private nextId = 1;

  import(
    files: readonly ProcedureBookYamlFile[],
  ): Promise<ProcedureBookImportResult> {
    const slot = this.ensureSlot();
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<ProcedureBookImportResult>((resolve, reject) => {
      slot.pending.set(id, { resolve, reject });
      slot.worker.ref();
      try {
        const request: ProcedureBookYamlImportRequest = { id, files };
        slot.worker.postMessage(request);
      } catch (err) {
        this.settle(slot, id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async onModuleDestroy(): Promise<void> {
    const slot = this.slot;
    if (slot === null) return;
    this.retire(
      slot,
      new ProcedureBookYamlImportFailedError(
        'procedure book import worker stopped',
      ),
    );
    await slot.worker.terminate();
  }

  /**
   * 워커를 띄운다. 빌드 산출물에서는 `.js` 진입 파일을 쓴다. ts-jest 로 도는 테스트에서는 이 파일이 `.ts` 라서
   * `.ts` 진입 파일을 ts-node 로 읽는다. 테스트가 죽는 워커를 넣으려고 바꿔 쓴다.
   */
  protected createWorker(): Worker {
    if (__filename.endsWith('.ts')) {
      return new Worker(join(__dirname, `${WORKER_ENTRY}.ts`), {
        execArgv: ['--require', 'ts-node/register/transpile-only'],
      });
    }
    return new Worker(join(__dirname, `${WORKER_ENTRY}.js`));
  }

  private ensureSlot(): WorkerSlot {
    if (this.slot !== null) return this.slot;
    const slot: WorkerSlot = {
      worker: this.createWorker(),
      pending: new Map(),
    };
    slot.worker.on('message', (reply: ProcedureBookYamlImportReply) => {
      const entry = this.settle(slot, reply.id);
      if (entry === undefined) return;
      if ('error' in reply) {
        entry.reject(
          new ProcedureBookYamlImportFailedError(
            `procedure book import failed: ${reply.error}`,
          ),
        );
      } else {
        entry.resolve(reply.result);
      }
    });
    slot.worker.on('messageerror', (err) => {
      this.logger.error(
        `procedure book import worker reply unreadable: ${err.message}`,
      );
      this.retire(
        slot,
        new ProcedureBookYamlImportFailedError(
          `procedure book import worker reply unreadable: ${err.message}`,
        ),
      );
      void slot.worker.terminate();
    });
    slot.worker.on('error', (err: unknown) => {
      const message = errorMessage(err);
      this.logger.error(`procedure book import worker failed: ${message}`);
      this.retire(
        slot,
        new ProcedureBookYamlImportFailedError(
          `procedure book import worker failed: ${message}`,
        ),
      );
    });
    slot.worker.on('exit', (code) => {
      this.retire(
        slot,
        new ProcedureBookYamlImportFailedError(
          `procedure book import worker exited with code ${code}`,
        ),
      );
    });
    this.slot = slot;
    return slot;
  }

  /** 맡긴 가져오기 하나를 목록에서 뺀다. 남은 가져오기가 없으면 워커가 프로세스 종료를 막지 않게 한다. */
  private settle(slot: WorkerSlot, id: number): PendingImport | undefined {
    const entry = slot.pending.get(id);
    slot.pending.delete(id);
    if (slot.pending.size === 0) slot.worker.unref();
    return entry;
  }

  /** 워커를 더 쓰지 않는다. 그 워커에 맡긴 가져오기를 모두 거절한다. 다음 가져오기는 새 워커를 띄운다. */
  private retire(slot: WorkerSlot, error: Error): void {
    if (this.slot === slot) this.slot = null;
    const pending = [...slot.pending.values()];
    slot.pending.clear();
    slot.worker.unref();
    for (const entry of pending) entry.reject(error);
  }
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
