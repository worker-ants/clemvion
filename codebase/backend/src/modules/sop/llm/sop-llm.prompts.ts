/**
 * SOP LLM 연산의 프롬프트. 근거: NERV `CLE-SOP-TURN-LLM` 「프롬프트 언어」 · 「응답 작성」.
 *
 * - 지시문(system)은 영어다. 판정 이유는 한국어로 쓰게 하고, 작성은 답할 언어를 따로 정한다.
 * - 절차집 문장과 고객 메시지 · 대화 기록은 원문 그대로 사용자 메시지(user)에 넣는다.
 * - 지시문은 코드와 함께 배포한다. 워크스페이스가 고칠 수 없다.
 * - 추적에는 프롬프트 이름 · 버전과 지시문 본문 해시(SHA-256 앞 12자)를 남긴다. 해시는 입력과 무관하다.
 *   지시문을 고치면 버전을 올린다.
 * - 프롬프트에는 스펙이 정한 입력만 넣는다. 실행 귀속 값 같은 것은 넣지 않는다.
 */
import { createHash } from 'node:crypto';
import type {
  SopClassifyPurpose,
  SopClassifyRequest,
  SopComposePurpose,
  SopComposeRequest,
  SopExtractRequest,
  SopJudgePurpose,
  SopJudgeRequest,
  SopLlmFocus,
} from '../runner/sop-runner.ports';
import type { SopHistoryEntry } from '../runner/sop-runner.types';
import { nameOfValue, type SopNamedValueType } from '../runner/sop-value-names';
import { SOP_NONE_OPTION } from './sop-llm.output';

export interface SopPrompt {
  /** 추적의 `promptVersion`. `<이름>@<버전>` */
  version: string;
  /** 지시문 본문 SHA-256 앞 12자 */
  hash: string;
  /** 지시문(system 메시지) */
  system: string;
}

function prompt(name: string, version: number, lines: string[]): SopPrompt {
  const system = lines.join('\n');
  return {
    version: `${name}@${version}`,
    hash: createHash('sha256').update(system).digest('hex').slice(0, 12),
    system,
  };
}

/* ─────────── 분류 ─────────── */

const CLASSIFY_TASK: Record<SopClassifyPurpose, string[]> = {
  concept: [
    "Pick the topic that the customer's latest message is mainly about.",
    'If the latest message only answers a question the agent asked about a request already under way, it is not a new request. Pick the topic that request started with.',
  ],
  procedure: [
    "The request in focus is about the topic shown. Pick the way of handling it that the customer's latest message asks for.",
  ],
  choice_answer: [
    "The customer was asked to choose between options. Pick the option that the customer's latest message chooses.",
  ],
  need: [
    "Pick the candidate that the customer's latest message gives as the value asked for in the request in focus.",
  ],
  list_pick: [
    'The candidates are the rows of one list. The customer may not have seen the list yet.',
    "Pick the row that the customer's latest message points to: by its name or part of its name, by another detail in the row such as an option or a date, or by its position in a list the customer was shown.",
    'Pick a row only if the message fits that row and no other.',
    `What the customer wants done, the reason for it, and what the customer thinks of the item do not point to a row. If the message says nothing more than that, answer ${SOP_NONE_OPTION}, even if one row seems more likely.`,
  ],
};

/**
 * 목적마다 지시문 버전. 지시문 본문을 바꾸면 올린다.
 * concept@2: 문제와 원하는 처리를 요청 하나로 보고, 되묻는 질문의 답은 진행 중인 요청의 주제로 고른다.
 * list_pick@2: 목록을 조회한 그 턴에도 쓰므로 보여 줬다고 적지 않고, 고객이 가리키지 않은 행은 고르지 않는다.
 */
const CLASSIFY_VERSION: Record<SopClassifyPurpose, number> = {
  concept: 2,
  procedure: 1,
  choice_answer: 1,
  need: 1,
  list_pick: 2,
};

const CLASSIFY_RULES = [
  'Rules:',
  `- Answer only with a candidate id from the list. If no candidate fits, answer ${SOP_NONE_OPTION}.`,
  '- Decide from the latest message. Use the conversation only to understand it.',
  '- Do not guess what the customer did not say.',
];

/** 여러 요청을 함께 받는 분류(`multi`)의 규칙. 개념 분류만 쓴다. */
const CLASSIFY_OTHERS_RULES = [
  '- A problem and what the customer wants done about it are one request. Pick the one candidate that fits it best as "primary", and do not put another candidate for the same request in "others".',
  '- Different things that the customer wants done are separate requests, even in one sentence. Keep all of them.',
  '- "others": the other candidates that the latest message also asks for, in the order they appear. Leave it empty if there are none.',
  '- Candidates marked "primary only" never go in "others".',
  '- "dependsOn": for each entry in "others", the id of another requested candidate that has to be handled first, or null.',
];

function classifyPrompt(
  purpose: SopClassifyPurpose,
  multi: boolean,
): SopPrompt {
  const format = multi
    ? `{"primary": "<candidate id or ${SOP_NONE_OPTION}>", "others": [{"id": "<candidate id>", "dependsOn": "<candidate id or null>"}]}`
    : `{"primary": "<candidate id or ${SOP_NONE_OPTION}>"}`;
  return prompt(
    `sop.classify.${purpose}${multi ? '' : '.single'}`,
    CLASSIFY_VERSION[purpose],
    [
      'You classify messages for a customer-support agent.',
      ...CLASSIFY_TASK[purpose],
      '',
      ...CLASSIFY_RULES,
      ...(multi ? CLASSIFY_OTHERS_RULES : []),
      '',
      'Output a single JSON object and nothing else:',
      format,
    ],
  );
}

const CLASSIFY_PROMPTS = new Map<string, SopPrompt>();

export function sopClassifyPrompt(request: SopClassifyRequest): SopPrompt {
  const key = `${request.purpose}:${request.multi}`;
  let found = CLASSIFY_PROMPTS.get(key);
  if (!found) {
    found = classifyPrompt(request.purpose, request.multi);
    CLASSIFY_PROMPTS.set(key, found);
  }
  return found;
}

export function sopClassifyInput(request: SopClassifyRequest): string {
  const candidates = request.candidates.map((candidate) => {
    const description = candidate.description
      ? ` — ${candidate.description}`
      : '';
    const only = candidate.primaryOnly ? ' (primary only)' : '';
    return `- ${candidate.id}: ${candidate.label}${description}${only}`;
  });
  candidates.push(`- ${SOP_NONE_OPTION}: none of the above`);
  const sections = [historySection(request.history)];
  if (request.focus) sections.push(focusSection(request.focus));
  if (request.choiceContext) {
    sections.push(
      [
        'Options shown to the customer:',
        listOrNone(request.choiceContext.offered),
        'Options already ruled out:',
        listOrNone(request.choiceContext.excluded),
      ].join('\n'),
    );
  }
  sections.push(['Candidates:', ...candidates].join('\n'));
  sections.push(latestMessageSection(request.utterance));
  return sections.join('\n\n');
}

/* ─────────── 값 추출 ─────────── */

const EXTRACT_PROMPT = prompt('sop.extract', 1, [
  'You extract values from messages for a customer-support agent.',
  "For each field listed, find the value that the customer's latest message gives for the request in focus.",
  '',
  'Rules:',
  '- Use only what the customer wrote. Do not guess, infer, or fill in defaults. If the message does not give a value, use null.',
  '- "value" must fit the field type: a string, a number, true or false, one of the listed values for enum, or free text for text.',
  '- "quote": the exact part of the latest message that the value comes from, copied character for character. Use null if the value is not written in the message.',
  '',
  'Output a single JSON object and nothing else:',
  '{"values": {"<field name>": {"value": <value or null>, "quote": "<exact text or null>"}}}',
]);

export function sopExtractPrompt(): SopPrompt {
  return EXTRACT_PROMPT;
}

/** 선택지 하나. 값 이름이 있으면 `값 = 이름` 으로 적는다. */
function enumOption(type: SopNamedValueType, value: string): string {
  const name = nameOfValue(type, value);
  return name === value ? value : `${value} = ${String(name)}`;
}

export function sopExtractInput(request: SopExtractRequest): string {
  const fields = request.fields.map((field) => {
    const values = field.type.values?.length
      ? ` (one of: ${field.type.values.map((value) => enumOption(field.type, value)).join(', ')})`
      : '';
    const description = field.description ? ` — ${field.description}` : '';
    return `- ${field.name}: ${field.type.kind}${values}${description}`;
  });
  return [
    historySection(request.history),
    focusSection(request.focus),
    ['Fields:', ...fields].join('\n'),
    latestMessageSection(request.utterance),
  ].join('\n\n');
}

/* ─────────── 판정 ─────────── */

const JUDGE_TASK: Record<SopJudgePurpose, string> = {
  semantic_value: 'Decide whether the value meets the condition.',
  semantic_text:
    'The value is a text written by an assistant, not by the customer. Decide whether it meets the condition.',
  intent:
    'Decide whether carrying out the request in focus with these values matches what the customer asked for.',
};

const JUDGE_PROMPTS = new Map<SopJudgePurpose, SopPrompt>();

export function sopJudgePrompt(request: SopJudgeRequest): SopPrompt {
  let found = JUDGE_PROMPTS.get(request.purpose);
  if (!found) {
    found = prompt(`sop.judge.${request.purpose}`, 1, [
      'You check conditions for a customer-support agent.',
      JUDGE_TASK[request.purpose],
      '',
      'Rules:',
      '- Answer "true" or "false" only when the condition and the information given decide it. Otherwise answer "undecidable".',
      '- Do not guess facts that are not given.',
      '- Write "reason" in Korean, in one short sentence. A support staff member reads it.',
      '',
      'Output a single JSON object and nothing else:',
      '{"verdict": "true" | "false" | "undecidable", "reason": "<one sentence in Korean>"}',
    ]);
    JUDGE_PROMPTS.set(request.purpose, found);
  }
  return found;
}

export function sopJudgeInput(request: SopJudgeRequest): string {
  return [
    historySection(request.history),
    focusSection(request.focus),
    `Condition:\n${request.question}`,
    `Value:\n${valueText(request.value)}`,
    latestMessageSection(request.utterance),
  ].join('\n\n');
}

/* ─────────── 작성 ─────────── */

const COMPOSE_TASK: Record<SopComposePurpose, string[]> = {
  reply: [
    'You write the message that a customer-support agent sends to the customer.',
    'The materials list each request with its state, the values confirmed with the customer, tool results, guide documents, questions to ask, and refusals or handovers.',
    'When a request has several values to ask for, ask for all of them in this one message. Do not leave any of them for a later message.',
    'When several requests wait for the customer, write about them in the order the materials list them.',
    'A request with "awaitingConfirm": true has not been submitted yet. The customer sees a confirmation card for it with this message, and it goes ahead only after the customer confirms it on the card. Ask the customer to check the card and confirm there.',
    'For such a request, do not say that it was received or is being processed, or that the store is checking it. If a guide document says the store checks requests, that happens only after the customer confirms.',
    'A request with "awaitingApproval" was confirmed by the customer and now waits for a staff member to check it. Say that a staff member is checking it. The only thing you can tell about the wait is when it was requested, given in "requestedAt".',
    'For such a request, do not say that it was approved, finalized, or completed, and do not say when the check will finish.',
  ],
  card_summary: [
    'You write a short summary of the action that the customer is asked to confirm, in one or two sentences.',
    'Do not say the action is done. It has not been carried out yet.',
  ],
  need_text: [
    'You write the text for the value named in the materials, using the source values given and the conversation.',
  ],
};

/**
 * AI 가 만든 값의 표시를 읽는 규칙. 목적마다 재료에 실리는 표시가 달라서 따로 둔다. 응답 재료는 작성한 값(`llm-composed`)에만
 * 붙이고, 카드 요약 재료는 고객의 말을 분류한 값에도 붙인다(`CLE-SOP-TURN` REQ-SOPTURN-034). need_text 재료에는 표시가 없다.
 */
const COMPOSE_AI_VALUE_RULE: Record<SopComposePurpose, string[]> = {
  reply: [
    '- A value with "aiGenerated": true was written by the assistant. It is not something the customer said. Do not present it as the customer\'s words.',
  ],
  card_summary: [
    '- A value with "aiGenerated": true was written by the assistant, or chosen by the assistant from what the customer said. Do not present it as the customer\'s words.',
  ],
  need_text: [],
};

const composeRules = (purpose: SopComposePurpose): string[] => [
  'Rules:',
  '- Use only facts that are in the materials. Never write order numbers, dates, amounts, or other facts that are not there.',
  '- Do not say an action is done unless the materials say it was carried out. Describe cancelled, handed-over, and waiting requests as they are.',
  ...COMPOSE_AI_VALUE_RULE[purpose],
  '- Use guide documents only for general guidance. Take facts about this customer only from tool results.',
  '- Do not write internal codes, such as a status given only as a letter. Use the name given in the materials. If there is no name, leave the code out.',
  "- Write in the language of the customer's last message. If there is no such message or its language is unclear, write in Korean.",
  '- Output only the text, with no preface.',
];

/**
 * 목적마다 지시문 버전. 지시문 본문을 바꾸면 올린다. 근거는 NERV `CLE-SOP-TURN-LLM` 「응답 작성」이다.
 * reply@2: 함께 묻기. reply@3 · card_summary@2 · need_text@2: 내부 코드를 쓰지 않는다.
 * reply@4: 확인 카드를 기다리는 요청은 아직 접수되지 않았고 고객이 카드에서 확정해야 한다고 쓴다.
 * reply@5 · card_summary@3 · need_text@3: AI 가 만든 값을 재료에 실리는 표시(`aiGenerated`)로 설명한다. 표시가 없는
 * need_text 에서는 그 규칙을 뺀다.
 * reply@6: 담당자의 승인을 기다리는 요청은 확인을 기다린다고 알리고 요청한 시각만 말한다(`CLE-SOP-APPROVAL` 「고객에게 보이는 것」).
 */
const COMPOSE_VERSION: Record<SopComposePurpose, number> = {
  reply: 6,
  card_summary: 3,
  need_text: 3,
};

const COMPOSE_PROMPTS = new Map<SopComposePurpose, SopPrompt>();

export function sopComposePrompt(request: SopComposeRequest): SopPrompt {
  let found = COMPOSE_PROMPTS.get(request.purpose);
  if (!found) {
    found = prompt(
      `sop.compose.${request.purpose}`,
      COMPOSE_VERSION[request.purpose],
      [...COMPOSE_TASK[request.purpose], '', ...composeRules(request.purpose)],
    );
    COMPOSE_PROMPTS.set(request.purpose, found);
  }
  return found;
}

export function sopComposeInput(request: SopComposeRequest): string {
  const sections = [
    historySection(request.history),
    `Customer's last message:\n${request.lastCustomerMessage ?? '(none)'}`,
    `Materials (JSON):\n${JSON.stringify(request.materials, null, 2)}`,
  ];
  if (request.maxLength !== undefined) {
    sections.push(`Length limit: at most ${request.maxLength} characters.`);
  }
  if (request.rewriteReason) {
    sections.push(
      `Your previous text was rejected for this reason. Write it again:\n${request.rewriteReason}`,
    );
  }
  return sections.join('\n\n');
}

/* ─────────── 공통 ─────────── */

/** 대화 기록. runner 가 이미 최근 `SOP_HISTORY_MESSAGES` 개로 자른 것을 그대로 쓴다. */
function historySection(history: SopHistoryEntry[]): string {
  if (history.length === 0) return 'Conversation so far:\n(none)';
  const lines = history.map((entry) => {
    const input = entry.input ? ` (${entry.input})` : '';
    return `${entry.role}${input}: ${entry.text}`;
  });
  return ['Conversation so far (oldest first):', ...lines].join('\n');
}

function focusSection(focus: SopLlmFocus): string {
  const lines = [`Request in focus: ${focus.conceptLabel}`];
  if (focus.procedureLabel) lines.push(`Procedure: ${focus.procedureLabel}`);
  return lines.join('\n');
}

function latestMessageSection(utterance: string): string {
  return `Customer's latest message:\n${utterance}`;
}

function listOrNone(items: string[]): string {
  return items.length > 0
    ? items.map((item) => `- ${item}`).join('\n')
    : '(none)';
}

function valueText(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value ?? null, null, 2);
}
