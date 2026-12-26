/** PDF 하나를 읽은 결과. 워커가 구조화 복제로 돌려준다. */
export type SopAuthoringPdfReply =
  | { ok: true; pages: SopAuthoringPdfPage[] }
  | { ok: false; reason: 'password' | 'corrupt' | 'too_many_pages' };

export interface SopAuthoringPdfPage {
  /** 1부터 센 쪽 번호 */
  page: number;
  text: string;
}

export interface SopAuthoringPdfRequest {
  data: Uint8Array;
  maxPages: number;
}
