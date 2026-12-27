import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { PdfWorkerPage } from '../../../knowledge-base/parsers/pdf-worker.protocol';
import { PdfWorkerReader } from '../../../knowledge-base/parsers/pdf-worker-reader';
import { SOP_AUTHORING_PDF_LIMITS } from '../sop-authoring.config';
import {
  authoringFileUnreadable,
  authoringPdfBusy,
  authoringPdfInterrupted,
  authoringSourceTooLong,
} from '../sop-authoring-exceptions';
import { NFC_MAX_SHRINK } from '../sop-authoring-text';

/**
 * 작성 어시스턴트가 받은 PDF 를 글로 바꾼다. 근거: NERV `CLE-SOP-AUTHOR` 「입력」 · 「상한」.
 *
 * 읽는 일과 한도는 지식 저장소와 같은 `PdfWorkerReader` 가 맡고 여기서는 읽지 못한 까닭을 응답으로 바꾼다. 한도와
 * 차례는 지식 저장소와 따로다.
 */
@Injectable()
export class SopAuthoringPdfReader implements OnModuleDestroy {
  private readonly reader = new PdfWorkerReader(
    SOP_AUTHORING_PDF_LIMITS,
    new Logger(SopAuthoringPdfReader.name),
  );

  /** 글이 있는 쪽만 돌려준다. `maxChars` 는 원문의 글자 수 상한이다. 받는 쪽이 글을 정리한 뒤 다시 센다. */
  async read(data: Uint8Array, maxChars: number): Promise<PdfWorkerPage[]> {
    const result = await this.reader.read(
      data,
      // 한 글자가 UTF-16 두 단위일 수 있다.
      maxChars * NFC_MAX_SHRINK * 2,
    );
    if (result.ok) return result.pages;
    switch (result.reason) {
      case 'too_many_pages':
        throw authoringSourceTooLong('pages', SOP_AUTHORING_PDF_LIMITS.pages);
      case 'too_long':
        throw authoringSourceTooLong('chars', maxChars);
      case 'busy':
        throw authoringPdfBusy();
      case 'closed':
        throw authoringPdfInterrupted();
      default:
        throw authoringFileUnreadable(result.reason);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.reader.close();
  }
}
