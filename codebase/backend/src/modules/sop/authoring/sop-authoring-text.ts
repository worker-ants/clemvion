/**
 * PostgreSQL 이 받지 않거나 화면에 보이지 않는 글자를 뺀다. NUL 과 짝 없는 서로게이트는 `jsonb` 와 `text` 에 저장하지
 * 못한다. 줄바꿈과 탭은 남긴다.
 */
export const removeUnstorable = (value: string): string =>
  value.replace(
    // eslint-disable-next-line no-control-regex
    /[\p{Cs}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd\ufeff]/gu,
    '',
  );

/** NFC 로 합치면 글자 수가 많아야 이만큼으로 줄어든다. 가장 길게 나뉘는 글자가 네 글자다(UAX #15). */
export const NFC_MAX_SHRINK = 4;

/** 이어진 결합 문자 가운데 남기는 수는 30개다. 유니코드의 Stream-Safe 형식(UAX #15)과 같다. */
const LONG_COMBINING_RUN = /(\p{M}{30})\p{M}+/gu;

/**
 * 글을 NFC 로 맞춘다.
 *
 * 결합 문자의 순서를 맞추는 시간은 이어진 길이의 제곱으로 늘고 그동안 서버가 멈춘다. 그래서 길게 이어진 것을 먼저 자른다.
 */
export const toNfc = (value: string): string =>
  value.replace(LONG_COMBINING_RUN, '$1').normalize('NFC');
