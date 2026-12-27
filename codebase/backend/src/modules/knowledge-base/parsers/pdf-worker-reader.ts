import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Logger } from '@nestjs/common';
import type {
  PdfWorkerPage,
  PdfWorkerReply,
  PdfWorkerRequest,
} from './pdf-worker.protocol';

const WORKER_ENTRY = 'pdf.worker';

/** 워커가 쓰는 메모리를 다시 재기까지 쉬는 시간. */
const MEMORY_CHECK_MS = 100;

export interface PdfWorkerLimits {
  pages: number;
  /** 워커를 띄운 뒤부터 센다. 차례를 기다린 시간은 넣지 않는다. */
  timeoutMs: number;
  memoryMb: number;
  /** 차례를 기다릴 수 있는 요청 수. `null` 이면 세지 않는다. */
  waiting: number | null;
}

export type PdfReadFailure =
  | Extract<PdfWorkerReply, { ok: false }>['reason']
  | 'timeout'
  | 'memory'
  /** 기다리는 요청이 너무 많아 읽지 않았다. */
  | 'busy'
  /** 서버가 내려가면서 멈췄다. 파일 탓이 아니다. */
  | 'closed';

export type PdfReadResult =
  { ok: true; pages: PdfWorkerPage[] } | { ok: false; reason: PdfReadFailure };

/**
 * PDF 를 별도 스레드에서 글로 바꾼다. 근거: NERV `CLE-KB-EMBED` 「PDF 읽기 한도」 · `CLE-SOP-AUTHOR` 「상한」.
 *
 * 작은 파일도 읽는 데 오래 걸리거나 메모리를 많이 쓸 수 있고 읽는 동안에는 멈출 수 없다. 그래서 파일마다 워커를 새로
 * 띄우고 한도를 넘으면 워커를 끝낸다. 인스턴스마다 한 번에 하나만 읽고 나머지는 차례를 기다린다.
 *
 * 읽지 못한 까닭은 던지지 않고 `reason` 으로 돌려준다. 부르는 쪽마다 사용자에게 알리는 방법이 다르다.
 */
export class PdfWorkerReader {
  /** 차례를 기다리는 요청을 깨우는 함수. 온 순서다. */
  private readonly queue: (() => void)[] = [];
  private busy = false;
  private closed = false;
  private worker: Worker | null = null;

  constructor(
    private readonly limits: PdfWorkerLimits,
    private readonly logger: Pick<Logger, 'warn'>,
  ) {}

  /** 글이 있는 쪽만 돌려준다. */
  async read(data: Uint8Array, maxTextLength?: number): Promise<PdfReadResult> {
    if (!(await this.takeTurn())) return { ok: false, reason: 'busy' };
    let result: PdfReadResult = { ok: false, reason: 'closed' };
    try {
      if (!this.closed) {
        result = await this.run({
          data,
          maxPages: this.limits.pages,
          maxTextLength,
        });
      }
    } finally {
      this.passTurn();
    }
    // 서버가 내려가면서 끝낸 워커의 결과는 파일의 상태를 말해 주지 않는다.
    return this.closed ? { ok: false, reason: 'closed' } : result;
  }

  /** 읽던 것을 멈추고 기다리던 요청을 모두 돌려보낸다. */
  async close(): Promise<void> {
    this.closed = true;
    for (const wake of this.queue.splice(0)) wake();
    await this.worker?.terminate();
  }

  /** ts-jest 로 도는 테스트에서는 이 파일이 `.ts` 라서 진입 파일을 ts-node 로 읽는다. 테스트만 재정의한다. */
  protected createWorker(request: PdfWorkerRequest): Worker {
    const isSource = __filename.endsWith('.ts');
    const worker = new Worker(
      join(__dirname, `${WORKER_ENTRY}.${isSource ? 'ts' : 'js'}`),
      {
        workerData: request,
        resourceLimits: { maxOldGenerationSizeMb: this.limits.memoryMb },
        // 라이브러리가 콘솔에 쓰는 경고에 문서의 내용이 섞일 수 있어 서버 로그로 잇지 않는다.
        stdout: true,
        stderr: true,
        ...(isSource
          ? { execArgv: ['--require', 'ts-node/register/transpile-only'] }
          : {}),
      },
    );
    // 읽지 않으면 끝날 때까지 메모리에 쌓인다.
    worker.stdout.resume();
    worker.stderr.resume();
    return worker;
  }

  /** 차례가 오면 `true`. 기다리는 요청이 이미 많으면 바로 `false`. */
  private async takeTurn(): Promise<boolean> {
    if (!this.busy) {
      this.busy = true;
      return true;
    }
    const { waiting } = this.limits;
    if (waiting !== null && this.queue.length >= waiting) return false;
    await new Promise<void>((resolve) => this.queue.push(resolve));
    return true;
  }

  /** 기다리는 요청이 있으면 차례를 바로 넘긴다. */
  private passTurn(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.busy = false;
  }

  private async run(request: PdfWorkerRequest): Promise<PdfReadResult> {
    const worker = this.createWorker(request);
    this.worker = worker;
    let deadline: NodeJS.Timeout | undefined;
    let memoryCheck: NodeJS.Timeout | undefined;
    try {
      return await new Promise((resolve) => {
        // 워커가 끝날 때 밀린 답 · 에러와 `exit` 이 한 번에 온다. 먼저 온 것만 결과로 본다.
        let settled = false;
        const settle = (result: PdfReadResult) => {
          settled = true;
          resolve(result);
        };
        const lost = (what: string) => {
          if (settled) return;
          if (!this.closed) this.logger.warn(`PDF worker stopped: ${what}`);
          settle({ ok: false, reason: 'corrupt' });
        };
        const checkMemoryLater = () => {
          if (!settled) memoryCheck = setTimeout(checkMemory, MEMORY_CHECK_MS);
        };
        // `resourceLimits` 는 V8 힙만 막는다. 압축을 푼 버퍼는 힙 밖에 있어 따로 잰다.
        const checkMemory = () => {
          worker.getHeapStatistics().then(
            ({ used_heap_size: heap, external_memory: external }) => {
              if (settled) return;
              if (heap + external > this.limits.memoryMb * 1024 * 1024) {
                settle({ ok: false, reason: 'memory' });
              } else {
                checkMemoryLater();
              }
            },
            // 워커가 아직 뜨지 않았거나 이미 끝났으면 거절한다. 끝났으면 `exit` 이 결과를 정하므로 다시 물어도 된다.
            checkMemoryLater,
          );
        };
        deadline = setTimeout(
          () => settle({ ok: false, reason: 'timeout' }),
          this.limits.timeoutMs,
        );
        checkMemoryLater();
        worker.on('message', (reply: PdfWorkerReply) => settle(reply));
        worker.on('messageerror', () => lost('unreadable reply'));
        worker.on('error', (err: unknown) => {
          if (errorCode(err) === 'ERR_WORKER_OUT_OF_MEMORY') {
            settle({ ok: false, reason: 'memory' });
          } else {
            // 메시지에 문서의 내용이 섞일 수 있어 종류만 적는다.
            lost(errorKind(err));
          }
        });
        worker.on('exit', (code) => lost(`exit code ${code}`));
      });
    } finally {
      clearTimeout(deadline);
      clearTimeout(memoryCheck);
      worker.removeAllListeners();
      // 끝내는 동안 나는 에러는 결과와 상관없다. 듣는 곳이 없으면 프로세스가 죽는다.
      worker.on('error', () => undefined);
      this.worker = null;
      await worker.terminate();
    }
  }
}

function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function errorKind(err: unknown): string {
  const name = err instanceof Error ? err.name : typeof err;
  const code = errorCode(err);
  return code ? `${name} (${code})` : name;
}
