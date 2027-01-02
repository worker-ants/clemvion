import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "@/lib/i18n/dict/en";
import { ko } from "@/lib/i18n/dict/ko";
import {
  CONNECTION_TEST_CODE_TO_I18N,
  UNVERIFIED_REASON_TO_I18N,
} from "../integration-error-codes";

/*
 * 연결 테스트 결과 코드와 화면 문구 표의 대조. 백엔드에 코드가 늘면 화면에 영문 서버 문구가 그대로 보이고, 백엔드에서 사라진
 * 코드의 문구는 아무도 쓰지 않는다. 둘 다 여기서 걸린다. NERV CLE-INT-AUTH, Task CLE-T-KJJ68T · CLE-T-A87QFZ.
 */

// __dirname = .../codebase/frontend/src/lib/api/__tests__
const TEST_CODES = path.join(
  __dirname,
  "../../../../../backend/src/modules/integrations/connection-test-codes.ts",
);
const MCP_TEST = path.join(
  __dirname,
  "../../../../../backend/src/modules/mcp/mcp-test-connection.service.ts",
);

function readBlock(file: string, pattern: RegExp): string {
  const match = fs.readFileSync(file, "utf8").match(pattern);
  if (match === null) throw new Error(`${pattern} not found in ${file}`);
  return match[1];
}

/** `export const <name> = { KEY: 'VALUE', ... } as const` 의 값. 주석 속 따옴표는 세지 않는다. */
function constantValues(name: string): string[] {
  const block = readBlock(
    TEST_CODES,
    new RegExp(`export const ${name} = \\{([\\s\\S]*?)\\} as const;`),
  );
  return [...block.matchAll(/^\s*[A-Z0-9_]+:\s*'([A-Z0-9_]+)',/gm)].map((m) => m[1]);
}

/** `export type McpFailureCode = | 'A' | 'B';` 의 값. */
function mcpFailureCodes(): string[] {
  const block = readBlock(
    MCP_TEST,
    /export type McpFailureCode =([\s\S]*?);/,
  );
  return [...block.matchAll(/\|\s*'([A-Z0-9_]+)'/g)].map((m) => m[1]);
}

function lookup(dict: unknown, key: string): unknown {
  return key.split(".").reduce<unknown>((node, part) => {
    if (typeof node !== "object" || node === null) return undefined;
    return (node as Record<string, unknown>)[part];
  }, dict);
}

describe("연결 테스트 결과 코드와 화면 문구", () => {
  it("실패 코드 표는 백엔드의 CONNECTION_TEST_CODES 와 McpFailureCode 를 합친 것과 같다", () => {
    const transport = constantValues("CONNECTION_TEST_CODES");
    const mcp = mcpFailureCodes();
    // 추출이 일부만 읽으면 양쪽이 함께 줄어 통과할 수 있어 갈래마다 하나 이상 있는지 본다.
    for (const prefix of ["EMAIL_", "DB_", "HTTP_"]) {
      expect(transport.some((code) => code.startsWith(prefix))).toBe(true);
    }
    expect(mcp.length).toBeGreaterThan(0);
    expect(Object.keys(CONNECTION_TEST_CODE_TO_I18N).sort()).toEqual(
      [...transport, ...mcp].sort(),
    );
  });

  it("이유 코드 표는 백엔드의 CONNECTION_TEST_UNVERIFIED_REASONS 와 같다", () => {
    const reasons = constantValues("CONNECTION_TEST_UNVERIFIED_REASONS");
    expect(reasons.length).toBeGreaterThan(0);
    expect(Object.keys(UNVERIFIED_REASON_TO_I18N).sort()).toEqual(
      reasons.sort(),
    );
  });

  it.each(
    Object.entries({
      ...CONNECTION_TEST_CODE_TO_I18N,
      ...UNVERIFIED_REASON_TO_I18N,
    }),
  )("%s 의 문구가 한국어와 영어 사전에 있다", (_code, key) => {
    for (const dict of [ko, en]) {
      const text = lookup(dict, key);
      expect(typeof text).toBe("string");
      expect(text).not.toBe("");
    }
    expect(lookup(ko, key)).not.toBe(lookup(en, key));
  });
});
