import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { DocumentError } from '../document-error';
import type { ParsedSegment } from './parser.factory';
import { type PdfWorkerLimits, PdfWorkerReader } from './pdf-worker-reader';

/** 지식 저장소 문서의 PDF 읽기 한도(NERV `CLE-KB-EMBED` 「PDF 읽기 한도」). */
export const KB_PDF_LIMITS: PdfWorkerLimits = {
  pages: 2_000,
  timeoutMs: 60_000,
  memoryMb: 512,
  // 기다리는 문서는 임베딩 큐가 한꺼번에 처리하는 수를 넘지 않는다.
  waiting: null,
};

/**
 * 지식 저장소에 올린 PDF 를 쪽마다 한 구간으로 나누고 1부터 센 쪽 번호를 붙인다. 글이 없는 쪽은 뺀다.
 *
 * 서버가 내려갈 때 큐 워커는 `onModuleDestroy` 에서 처리 중이던 문서를 끝까지 기다린다. 그때 읽기를 멈추면 멀쩡한 문서가
 * 실패로 남으므로 그다음 단계인 `onApplicationShutdown` 에서 닫는다.
 */
@Injectable()
export class KbPdfReader implements OnApplicationShutdown {
  private readonly reader = new PdfWorkerReader(
    KB_PDF_LIMITS,
    new Logger(KbPdfReader.name),
  );

  async read(data: Uint8Array): Promise<ParsedSegment[]> {
    const result = await this.reader.read(data);
    if (result.ok) {
      return result.pages.map(({ page, text }) => ({
        text,
        metadata: { page },
      }));
    }
    const { reason } = result;
    switch (reason) {
      case 'password':
      case 'corrupt':
      case 'too_many_pages':
      case 'timeout':
      case 'memory':
        throw new DocumentError(reason, `PDF could not be read: ${reason}`);
      // 지식 저장소는 글자 수와 기다리는 수에 한도를 두지 않아 서버가 내려갈 때(`closed`)만 온다.
      case 'too_long':
      case 'busy':
      case 'closed':
        throw new Error(`PDF reading was cancelled: ${reason}`);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.reader.close();
  }
}
