/** PDF 워커가 받는 값. 워커 하나가 PDF 하나를 읽고 끝난다. */
export interface PdfWorkerRequest {
  data: Uint8Array;
  /** 쪽수가 이보다 많으면 글을 뽑지 않는다. */
  maxPages: number;
  /** 뽑은 글의 길이(UTF-16 단위)가 이보다 길면 돌려주지 않는다. 없으면 길이를 보지 않는다. */
  maxTextLength?: number;
}

/** 글이 있는 쪽 하나. `page` 는 1부터 센다. */
export interface PdfWorkerPage {
  page: number;
  text: string;
}

export type PdfWorkerReply =
  | { ok: true; pages: PdfWorkerPage[] }
  | {
      ok: false;
      reason: 'password' | 'corrupt' | 'too_many_pages' | 'too_long';
    };
