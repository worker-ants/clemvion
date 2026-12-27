import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { SOP_AUTHORING_PDF_LIMITS } from '../sop-authoring.config';
import { authoringErrorKind } from '../sop-authoring-error-kind';
import {
  authoringFileUnreadable,
  authoringPdfBusy,
  authoringPdfInterrupted,
  authoringSourceTooLong,
} from '../sop-authoring-exceptions';
import { NFC_MAX_SHRINK } from '../sop-authoring-text';
import type {
  SopAuthoringPdfPage,
  SopAuthoringPdfReply,
  SopAuthoringPdfRequest,
} from './sop-authoring-pdf.protocol';

const WORKER_ENTRY = 'sop-authoring-pdf.worker';

/** 워커 하나가 쓸 수 있는 메모리(MB). 넘으면 워커만 죽고 읽지 못한 파일이 된다. */
const WORKER_MEMORY_MB = 512;

/**
 * PDF 를 별도 스레드에서 글로 바꾼다. 근거: NERV `CLE-SOP-AUTHOR` 「입력」 · 「상한」.
 *
 * 크기가 작아도 읽는 데 오래 걸리는 PDF 가 있고 읽는 동안에는 멈출 수 없다. 그래서 파일마다 워커를 새로 띄우고 시한이
 * 지나면 워커를 끝낸다. 서버마다 한 번에 하나만 읽고 나머지는 차례를 기다린다.
 */
@Injectable()
export class SopAuthoringPdfReader implements OnModuleDestroy {
  private readonly logger = new Logger(SopAuthoringPdfReader.name);
  /** 차례를 기다리는 요청을 깨우는 함수. 온 순서다. */
  private readonly waiting: (() => void)[] = [];
  private busy = false;
  private closed = false;
  private worker: Worker | null = null;

  /** 글이 있는 쪽만 돌려준다. `maxChars` 는 원문의 글자 수 상한이다. 받는 쪽이 글을 정리한 뒤 다시 센다. */
  async read(
    data: Uint8Array,
    maxChars: number,
  ): Promise<SopAuthoringPdfPage[]> {
    await this.takeTurn();
    let reply: SopAuthoringPdfReply | 'timeout';
    try {
      if (this.closed) throw authoringPdfInterrupted();
      reply = await this.run({
        data,
        maxPages: SOP_AUTHORING_PDF_LIMITS.pages,
        // 한 글자가 UTF-16 두 단위일 수 있다.
        maxTextLength: maxChars * NFC_MAX_SHRINK * 2,
      });
    } finally {
      this.passTurn();
    }
    // 서버가 내려가면서 워커를 끝낸 것은 파일 탓이 아니다.
    if (this.closed) throw authoringPdfInterrupted();
    if (reply === 'timeout') throw authoringFileUnreadable('timeout');
    if (reply.ok) return reply.pages;
    if (reply.reason === 'too_many_pages') {
      throw authoringSourceTooLong('pages', SOP_AUTHORING_PDF_LIMITS.pages);
    }
    if (reply.reason === 'too_long') {
      throw authoringSourceTooLong('chars', maxChars);
    }
    throw authoringFileUnreadable(reply.reason);
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    for (const wake of this.waiting.splice(0)) wake();
    await this.worker?.terminate();
  }

  /** 테스트만 재정의한다. */
  protected get timeLimitMs(): number {
    return SOP_AUTHORING_PDF_LIMITS.timeoutMs;
  }

  /** ts-jest 로 도는 테스트에서는 이 파일이 `.ts` 라서 진입 파일을 ts-node 로 읽는다. */
  protected createWorker(request: SopAuthoringPdfRequest): Worker {
    const isSource = __filename.endsWith('.ts');
    const worker = new Worker(
      join(__dirname, `${WORKER_ENTRY}.${isSource ? 'ts' : 'js'}`),
      {
        workerData: request,
        resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB },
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

  private async takeTurn(): Promise<void> {
    if (!this.busy) {
      this.busy = true;
      return;
    }
    if (this.waiting.length >= SOP_AUTHORING_PDF_LIMITS.waiting) {
      throw authoringPdfBusy();
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  /** 기다리는 요청이 있으면 차례를 바로 넘긴다. */
  private passTurn(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.busy = false;
  }

  private async run(
    request: SopAuthoringPdfRequest,
  ): Promise<SopAuthoringPdfReply | 'timeout'> {
    const worker = this.createWorker(request);
    this.worker = worker;
    let deadline: NodeJS.Timeout | undefined;
    try {
      return await new Promise((resolve) => {
        // 워커가 끝날 때 밀린 답 · 에러와 `exit` 이 한 번에 온다. 먼저 온 것만 결과로 본다.
        let settled = false;
        const settle = (reply: SopAuthoringPdfReply | 'timeout') => {
          settled = true;
          resolve(reply);
        };
        const lost = (what: string) => {
          if (settled) return;
          this.logger.warn(`authoring PDF worker stopped: ${what}`);
          settle({ ok: false, reason: 'corrupt' });
        };
        deadline = setTimeout(() => settle('timeout'), this.timeLimitMs);
        worker.on('message', settle);
        worker.on('messageerror', () => lost('unreadable reply'));
        worker.on('error', (err: unknown) => lost(authoringErrorKind(err)));
        worker.on('exit', (code) => lost(`exit code ${code}`));
      });
    } finally {
      clearTimeout(deadline);
      worker.removeAllListeners();
      // 끝내는 동안 나는 에러는 결과와 상관없다. 듣는 곳이 없으면 프로세스가 죽는다.
      worker.on('error', () => undefined);
      this.worker = null;
      await worker.terminate();
    }
  }
}
