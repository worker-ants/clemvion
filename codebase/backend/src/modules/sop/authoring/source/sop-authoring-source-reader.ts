import { Injectable } from '@nestjs/common';
import { codePointLength } from '../../../../common/utils/postgres-text';
import type {
  SopAuthoringPageStart,
  SopAuthoringSource,
  SopAuthoringSourceKind,
  SopAuthoringSourceText,
} from '../sop-authoring.types';
import { sopAuthoringLimits } from '../sop-authoring.config';
import {
  authoringFileTypeInvalid,
  authoringFileUnreadable,
  authoringSourceEmpty,
  authoringSourceNotSingle,
  authoringSourceTooLong,
} from '../sop-authoring-exceptions';
import { NFC_MAX_SHRINK, removeUnstorable, toNfc } from '../sop-authoring-text';
import { SopAuthoringPdfReader } from './sop-authoring-pdf-reader';

/** 저장하는 파일 이름의 글자 수. `source_name` 컬럼의 길이다. */
const MAX_NAME_CHARS = 255;

const PAGE_BREAK = '\n\n';

/** 올린 파일에서 쓰는 값 */
export type SopAuthoringUploadedFile = Pick<
  Express.Multer.File,
  'originalname' | 'buffer'
>;

export interface SopAuthoringSourceInput {
  text?: string;
  file?: SopAuthoringUploadedFile;
}

/**
 * 받은 글이나 파일을 글로 바꾸고 상한을 검사한다. 근거: NERV `CLE-SOP-AUTHOR` 「입력」.
 *
 * 모든 거절은 이유를 구분할 수 있는 코드로 하고 원문의 글은 싣지 않는다.
 */
@Injectable()
export class SopAuthoringSourceReader {
  constructor(private readonly pdf: SopAuthoringPdfReader) {}

  async read({
    text,
    file,
  }: SopAuthoringSourceInput): Promise<SopAuthoringSource> {
    if ((text === undefined) === (file === undefined)) {
      throw authoringSourceNotSingle();
    }
    if (file === undefined) {
      return checked('text', null, { text: clean(text ?? ''), pages: [] });
    }
    const name = fileName(file.originalname);
    const kind = /\.(md|txt|pdf)$/i.exec(name)?.[1].toLowerCase() as
      Exclude<SopAuthoringSourceKind, 'text'> | undefined;
    if (!kind) throw authoringFileTypeInvalid();
    if (file.buffer.length === 0) throw authoringSourceEmpty();
    if (kind === 'pdf') {
      return checked(
        kind,
        name,
        joinPages(
          await this.pdf.read(file.buffer, sopAuthoringLimits().sourceChars),
        ),
      );
    }
    return checked(kind, name, {
      text: clean(decodeUtf8(file.buffer)),
      pages: [],
    });
  }
}

function checked(
  kind: SopAuthoringSourceKind,
  name: string | null,
  source: SopAuthoringSourceText,
): SopAuthoringSource {
  if (source.text.trim() === '') throw authoringSourceEmpty();
  const chars = codePointLength(source.text);
  const { sourceChars } = sopAuthoringLimits();
  if (chars > sourceChars) throw authoringSourceTooLong('chars', sourceChars);
  return { ...source, kind, name, chars };
}

/** 합친 뒤에도 상한을 넘을 만큼 긴 글은 합치지 않고 거절한다. */
function clean(text: string): string {
  const plain = removeUnstorable(text.replace(/\r\n?|\f/g, '\n'));
  const { sourceChars } = sopAuthoringLimits();
  if (codePointLength(plain) > sourceChars * NFC_MAX_SHRINK) {
    throw authoringSourceTooLong('chars', sourceChars);
  }
  return toNfc(plain);
}

function decodeUtf8(data: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw authoringFileUnreadable('encoding');
  }
}

/** 쪽의 글을 빈 줄로 잇고 쪽마다 시작하는 자리를 남긴다. */
function joinPages(
  pages: readonly { page: number; text: string }[],
): SopAuthoringSourceText {
  const starts: SopAuthoringPageStart[] = [];
  let text = '';
  for (const { page, text: raw } of pages) {
    const pageText = clean(raw);
    if (pageText.trim() === '') continue;
    if (text !== '') text += PAGE_BREAK;
    starts.push({ page, start: text.length });
    text += pageText;
  }
  return { text, pages: starts };
}

/** 업로드 라이브러리는 파일 이름을 latin1 로 읽는다. 브라우저가 보낸 UTF-8 로 되돌린다. */
function fileName(originalname: string): string {
  const name = Buffer.from(originalname, 'latin1').toString('utf8');
  const chars = [...toNfc(removeUnstorable(name)).trim()];
  if (chars.length <= MAX_NAME_CHARS) return chars.join('');
  // 형식을 알 수 있게 확장자가 있는 뒤쪽을 남긴다.
  return chars.slice(-MAX_NAME_CHARS).join('');
}
