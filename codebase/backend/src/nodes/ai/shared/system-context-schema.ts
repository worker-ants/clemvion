/**
 * AI 노드 §11 (System Context Prefix) zod schema fragment 공통 헬퍼.
 *
 * Spec: spec/4-nodes/3-ai/0-common.md §11.
 *
 * AI Agent / Text Classifier / Information Extractor 3 노드 schema 가 동일한
 * `includeSystemContext` + `systemContextSections` 쌍을 갖는다. 각 노드의 다른
 * 필드들과의 표시 순서 (`order`) 만 다르므로 본 헬퍼는 `(orderStart, group)` 을
 * 받아 그 노드의 schema 객체 spread 에 그대로 쓸 수 있는 2 필드 fragment 를
 * 반환한다.
 *
 * SoT: 본 헬퍼 — 라벨·hint·options·default 가 단일 진실. 3 노드 schema 의 UI
 *      라벨이 sync 를 잃지 않도록 한다.
 */

import { z } from 'zod';
import {
  SYSTEM_CONTEXT_DEFAULT_INCLUDE,
  SYSTEM_CONTEXT_DEFAULT_SECTIONS,
} from './system-context-prefix.js';

const SECTION_OPTIONS = [
  { value: 'time', label: 'Current time (ISO 8601 with offset)' },
  { value: 'timezone', label: 'Timezone (IANA + UTC offset)' },
  { value: 'workspace', label: 'Workspace id / name' },
  { value: 'node', label: 'Node id / label / type' },
] as const;

const INCLUDE_HINT =
  'Prepend current time + timezone to the system prompt so the LLM avoids KST/UTC drift.';

// L7 (ai-review I1 security) — workspace / node 섹션은 워크스페이스 이름·노드
// 라벨·내부 ID 를 LLM 공급자에게 평문 송신한다. 사용자가 selecting 전에 인지
// 할 수 있도록 hint 한 줄로 명시. UI 자동 폼이 multiselect 아래 readonly hint
// 로 노출.
const SECTIONS_HINT =
  'Selecting "Workspace" or "Node" sends internal ids and labels to the LLM provider as plain text. Use with care for confidential workspaces.';

/**
 * 3 AI 노드 schema 의 §11 fragment 를 생성한다.
 *
 * @param orderStart `includeSystemContext` 의 UI order. `systemContextSections`
 *                   는 자동으로 `orderStart + 1`.
 * @param group      UI 그룹 라벨. default `'System Context'`.
 */
export function buildSystemContextSchemaFields(
  orderStart: number,
  group: string = 'System Context',
) {
  return {
    includeSystemContext: z
      .boolean()
      .default(SYSTEM_CONTEXT_DEFAULT_INCLUDE)
      .meta({
        ui: {
          label: 'Include System Context',
          widget: 'checkbox',
          order: orderStart,
          group,
          hint: INCLUDE_HINT,
        },
      }),
    systemContextSections: z
      .array(z.enum(['time', 'timezone', 'workspace', 'node']))
      .default([...SYSTEM_CONTEXT_DEFAULT_SECTIONS])
      .meta({
        ui: {
          label: 'Context Sections',
          widget: 'multiselect',
          order: orderStart + 1,
          group,
          options: [...SECTION_OPTIONS],
          visibleWhen: { field: 'includeSystemContext', equals: true },
          hint: SECTIONS_HINT,
        },
      }),
  };
}
