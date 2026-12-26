import type { ProcedureBookDefinitionError } from "@/lib/api/procedure-books";
import { fillKoreanTemplate } from "./korean-template";
import type { Locale } from "./types";

/**
 * 절차집 정의 형식 에러의 한국어 표(CLE-UI-I18N-BACKEND 규칙 5).
 *
 * - 백엔드는 영문 `message` 와 문장을 가르는 `code`, 끼운 값 `params` 를 보낸다. 영문 표는
 *   `codebase/backend/src/modules/sop/book/procedure-book-definition-messages.ts` 다.
 * - 키와 `{{이름}}` 은 백엔드 표와 같아야 한다. `procedure-book-definition-labels.test.ts` 가 두 표를 대조한다.
 */
export const PROCEDURE_BOOK_DEFINITION_KO: Readonly<Record<string, string>> = {
  // ── 값의 모양 ──
  "missing-required": "필수 항목이 없어요",
  "wrong-type": "{{expected}} 형식이어야 해요 (받은 값: {{received}})",
  "unlisted-type": "{{expected}} 가운데 하나여야 해요 (받은 값: {{received}})",
  "fixed-value": "{{value}} 만 쓸 수 있어요",
  "unlisted-value": "{{allowed}} 가운데 하나여야 해요",
  "unknown-key": "정의 형식에 없는 키예요",
  "too-short": "{{min}}자 이상이어야 해요",
  "below-minimum": "{{min}} 이상이어야 해요",
  "above-maximum": "{{max}} 이하여야 해요",
  "too-few-items": "{{min}}개 이상 적어야 해요",
  "too-many-items": "{{max}}개까지만 적을 수 있어요",
  "bad-name": "앞뒤 공백이 없는 1~{{max}}자 문자열이어야 해요",
  "unsupported-shape": "허용된 형식이 아니에요",
  "invalid-value": "값이 올바르지 않아요: {{detail}}",

  // ── 바인딩 ──
  "bad-response-path":
    "응답 경로는 'a.b[0].c' 꼴이어야 해요. 조각마다 키 이름 하나와 [n] 0개 이상을 적고, 빈 문자열은 본문 전체예요",
  "owner-path-or-check": "소유자 확인은 path 와 check 가운데 하나만 적어야 해요",
  "params-without-check": "params 는 check 와 함께만 적을 수 있어요",
  "bad-workflow-label":
    "워크플로우 이름표는 1~{{max}}자이고 글자나 숫자로 시작하고 끝나야 해요. 사이에는 빈칸 · _ · - 도 쓸 수 있어요",
  "bad-parameter-name": "파라미터 이름은 영문자나 _ 로 시작하고 영문자 · 숫자 · _ 로만 적어야 해요",

  // ── 정의 전체 ──
  "too-many-values": "정의의 값이 {{max}}개를 넘어요",
  "self-reference": "자기 자신을 가리키는 값은 쓸 수 없어요",
  "too-deep": "{{max}}단계보다 깊게 중첩할 수 없어요",
  "forbidden-key": "'{{key}}' 는 키로 쓸 수 없어요",

  // ── YAML 파일 ──
  "yaml-duplicate-key": "같은 키가 두 번 나와요",
  "yaml-multiple-documents": "파일 하나에 YAML 문서가 여러 개 있어요",
  "yaml-syntax": "YAML 로 읽지 못했어요: {{detail}}",
  "yaml-too-many-aliases": "별칭(alias)은 파일 하나에 {{max}}개까지 쓸 수 있어요",
  "yaml-non-string-key": "키는 문자열이어야 해요",
  "yaml-custom-tag": "사용자 정의 태그는 쓸 수 없어요: {{tag}}",
  "yaml-conversion": "YAML 을 값으로 바꾸지 못했어요: {{detail}}",
  "yaml-root-not-map": "파일의 최상위는 키와 값의 묶음(map)이어야 해요",
  "mixed-formats": "formatVersion 이 있는 clemvion 형식에는 agent-demo 형식의 키를 함께 쓸 수 없어요",
  "missing-format-version":
    "formatVersion 이 없으면 agent-demo 형식으로 읽어요. clemvion 형식이면 formatVersion: 1 을 적으세요",
  "duplicate-top-level-key": "최상위 키 '{{key}}' 가 '{{file}}' 에도 있어요",
};

/** 값의 종류 이름. 키는 백엔드 `PROCEDURE_BOOK_TYPE_NAMES` 와 같아야 한다. `expected` · `received` 에 실려 온다. */
export const PROCEDURE_BOOK_TYPE_NAME_KO: Readonly<Record<string, string>> = {
  string: "문자열",
  number: "숫자",
  integer: "정수",
  boolean: "불리언",
  object: "객체",
  array: "배열",
  null: "null",
};

/** 종류를 싣는 `params` 이름. 다른 값은 정의나 파일에서 온 것이라 번역하지 않는다. */
const TYPE_PARAMS = ["expected", "received"];

function koreanParams(params: Record<string, string | number>): Record<string, string | number> {
  const translated = { ...params };
  for (const name of TYPE_PARAMS) {
    const types = params[name];
    if (typeof types !== "string") continue;
    translated[name] = types
      .split(", ")
      .map((type) => (Object.hasOwn(PROCEDURE_BOOK_TYPE_NAME_KO, type) ? PROCEDURE_BOOK_TYPE_NAME_KO[type] : type))
      .join(", ");
  }
  return translated;
}

/**
 * 정의 형식 에러의 설명을 화면 언어로 돌려준다. 한국어가 아니거나, `code` 가 없거나, 표에 문장이 없거나, 문장에 끼울
 * 값이 `params` 에 없으면 서버가 보낸 `message` 를 그대로 돌려준다.
 */
export function translateProcedureBookDefinitionError(
  { code, message, params = {} }: Pick<ProcedureBookDefinitionError, "code" | "message" | "params">,
  locale: Locale,
): string {
  if (locale !== "ko" || code === undefined) return message;
  return fillKoreanTemplate(PROCEDURE_BOOK_DEFINITION_KO, code, koreanParams(params)) ?? message;
}
