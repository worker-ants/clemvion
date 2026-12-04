/**
 * 고객 식별 검증 설치 안내의 예시 코드 (CLE-WEBCHAT-IDENTITY-SECRET 「호스트 서버 예시」).
 *
 * 예시는 코드라서 화면 언어와 상관없이 영어로 둔다. 시크릿은 평문 대신 환경 변수 이름만 쓴다.
 * 서명 규격의 정본은 CLE-WEBCHAT-IDENTITY 「서명 규격」이다. 규격이 바뀌면 이 예시와 유저 가이드
 * (`content/docs/06-integrations-and-config/web-chat.mdx` 「서명 규격」)를 함께 고친다.
 */

import {
  buildBootConfig,
  escapeForScript,
  type WebChatBootInput,
} from "@/lib/web-chat/snippet";

export type IdentityServerExampleId = "node" | "python" | "php";

export interface IdentityServerExample {
  id: IdentityServerExampleId;
  /** 탭 이름. 언어 · 런타임 이름이라 번역하지 않는다. */
  label: string;
  code: string;
}

const NODE_EXAMPLE = [
  "const crypto = require('node:crypto');",
  "",
  "const issuedAt = Math.floor(Date.now() / 1000);",
  "const signature = crypto",
  "  .createHmac('sha256', process.env.CLEMVION_WEBCHAT_SECRET)",
  "  .update(`v1.${userId}.${issuedAt}`)",
  "  .digest('hex');",
].join("\n");

const PYTHON_EXAMPLE = [
  "import hashlib, hmac, os, time",
  "",
  "issued_at = int(time.time())",
  "signature = hmac.new(",
  '    os.environ["CLEMVION_WEBCHAT_SECRET"].encode(),',
  '    f"v1.{user_id}.{issued_at}".encode(),',
  "    hashlib.sha256,",
  ").hexdigest()",
].join("\n");

const PHP_EXAMPLE = [
  "$issuedAt = time();",
  "$signature = hash_hmac(",
  "    'sha256',",
  '    "v1.{$userId}.{$issuedAt}",',
  "    getenv('CLEMVION_WEBCHAT_SECRET')",
  ");",
].join("\n");

/** 호스트 서버가 `v1.{userId}.{issuedAt}` 를 HMAC-SHA256 hex 로 서명하는 예시. */
export const IDENTITY_SERVER_EXAMPLES: readonly IdentityServerExample[] = [
  { id: "node", label: "Node.js", code: NODE_EXAMPLE },
  { id: "python", label: "Python", code: PYTHON_EXAMPLE },
  { id: "php", label: "PHP", code: PHP_EXAMPLE },
];

/** boot 예시에 넣는 identity 자리 값. 실제 값은 호스트 서버가 회원마다 만든다. */
const IDENTITY_BOOT_PLACEHOLDER = {
  userId: "10293",
  issuedAt: 1764720000,
  signature: "<signature from your host server>",
} as const;

/**
 * 설치 스크립트의 boot 호출에 `identity` 를 더한 예시를 만든다.
 *
 * 로더 `<script>` 는 「설치 스크립트」 영역과 같아서 boot 호출 한 줄만 돌려준다. 값은
 * {@link escapeForScript} 로 `</script>` 를 이스케이프한다.
 */
export function buildIdentityBootSnippet(input: WebChatBootInput): string {
  const boot = { ...buildBootConfig(input), identity: IDENTITY_BOOT_PLACEHOLDER };
  return `ClemvionChat('boot', ${escapeForScript(JSON.stringify(boot, null, 2))});`;
}
