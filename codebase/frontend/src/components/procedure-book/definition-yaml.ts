/**
 * 정의 JSON 을 YAML 글로 쓴다. 저장 충돌 대화상자의 「내 변경 내려받기」가 쓴다(CLE-SOP-BOOK-UI 「상세」).
 *
 * 내려받은 파일은 「가져오기」로 다시 넣을 수 있어야 한다. 그래서 YAML 1.2 의 블록 형식만 쓰고 문자열은
 * 모두 JSON 문자열(큰따옴표, 같은 이스케이프)로 적는다. JSON 문자열은 YAML 큰따옴표 스칼라로 그대로 읽힌다.
 * 키도 평범한 이름이 아니거나 다른 값(`yes` · `null` · 숫자)으로 읽힐 수 있으면 따옴표로 감싼다.
 * 서버 내보내기(`exportProcedureBookYaml`)와 글자까지 같지는 않다.
 */

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_.\-]*$/;
// YAML 1.1 · 1.2 파서가 문자열이 아닌 값으로 읽을 수 있는 이름.
const RESERVED_KEY = /^(y|yes|n|no|true|false|on|off|null|~)$/i;

function key(name: string): string {
  return PLAIN_KEY.test(name) && !RESERVED_KEY.test(name) ? name : JSON.stringify(name);
}

function scalar(value: Json): string | null {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.length === 0 ? "[]" : null;
  return Object.keys(value).length === 0 ? "{}" : null;
}

function lines(value: Json, indent: number): string[] {
  const pad = " ".repeat(indent);
  const out: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      const inline = scalar(item);
      if (inline !== null) out.push(`${pad}- ${inline}`);
      else out.push(`${pad}-`, ...lines(item, indent + 2));
    }
    return out;
  }
  if (typeof value === "object" && value !== null) {
    for (const [name, item] of Object.entries(value)) {
      const inline = scalar(item);
      if (inline !== null) out.push(`${pad}${key(name)}: ${inline}`);
      else out.push(`${pad}${key(name)}:`, ...lines(item, indent + 2));
    }
  }
  return out;
}

export function definitionToYaml(definition: Record<string, unknown>): string {
  // JSON 으로 한 번 거쳐 undefined · 함수 같은 값은 빼고 JSON 값만 남긴다.
  const json = JSON.parse(JSON.stringify(definition)) as Json;
  return `${lines(json, 0).join("\n")}\n`;
}
