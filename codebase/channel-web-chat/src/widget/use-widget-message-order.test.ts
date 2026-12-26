import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { saveSession } from "@/lib/session-store";
import { useWidget } from "./use-widget";

/**
 * 표시 노드 결과 · 재전송된 이벤트 · 대화 스레드를 한 대화로 합치는 순서(NERV Task CLE-T-HX2X03 · CLE-T-JQQC4T).
 *
 * 이벤트는 백엔드가 내는 순서와 모양을 그대로 흉내 낸다. 표시 노드(버튼 없는 템플릿 · 캐러셀 · 표 · 차트)의 결과는
 * `execution.message` 로만 오고 대화 스레드에 없다. 단일 턴 AI 에이전트의 답은 스레드에만 있고 `execution.ai_message` 가
 * 없다. 순서 자료는 `codebase/backend/test/sop-agent-handover.e2e-spec.ts` 다.
 */

const ENDPOINTS = {
  stream: "/api/external/executions/e1/stream",
  submit: "/api/external/executions/e1/interact",
  status: "/api/external/executions/e1",
  cancel: "/api/external/executions/e1/cancel",
  refresh: "/api/external/executions/e1/refresh-token",
};
const API_BASE = "http://api.test/api";
const SOP = "n-sop";
const ANSWER = "n-answer";
const SHOW = "n-show";

type Wire = Record<string, unknown>;

/** 서버 시각. 초 단위로 앞뒤만 뜻이 있다. */
const at = (sec: number) => new Date(Date.UTC(2026, 11, 26, 0, 0, sec)).toISOString();

const turn = (source: string, nodeId: string, text: string, sec: number, extra: Wire = {}): Wire => ({
  source,
  nodeId,
  nodeLabel: nodeId,
  nodeType: nodeId === SOP ? "sop_agent" : "ai_agent",
  text,
  timestamp: at(sec),
  ...extra,
});
/** 스레드 순번은 서버가 쌓은 차례대로 붙인다. */
const threadOf = (turns: Wire[]): Wire => ({ turns: turns.map((t, seq) => ({ ...t, seq })) });
const waiting = (nodeId: string, turns: Wire[], sec: number, extra: Wire = {}): [string, Wire] => [
  "execution.waiting_for_input",
  {
    status: "waiting_for_input",
    interactionType: "ai_conversation",
    waitingNodeId: nodeId,
    conversationThread: threadOf(turns),
    timestamp: at(sec),
    ...extra,
  },
];
const template = (rendered: string, sec: number, extra: Wire = {}): [string, Wire] => [
  "execution.message",
  {
    nodeId: SHOW,
    nodeType: "template",
    presentations: [{ config: { outputFormat: "text" }, output: { rendered } }],
    timestamp: at(sec),
    ...extra,
  },
];
const aiMessage = (nodeId: string, message: string, sec: number): [string, Wire] => [
  "execution.ai_message",
  { nodeId, message, timestamp: at(sec) },
];
const userMessage = (nodeId: string, message: string, sec: number): [string, Wire] => [
  "execution.user_message",
  { nodeId, message, receivedAt: at(sec), timestamp: at(sec) },
];
const resumed = (sec: number): [string, Wire] => ["execution.resumed", { status: "running", timestamp: at(sec) }];

class ControllableEventSource {
  readonly listeners: Record<string, (e: MessageEvent) => void> = {};
  addEventListener(type: string, listener: (ev: MessageEvent) => void) {
    this.listeners[type] = listener;
  }
  close() {}
}

/** 상태 조회 스냅샷. `null` 이면 실행이 돌고 있다(대기 표면이 없다). */
function installServer(snapshot: { nodeId: string; turns: Wire[] } | null) {
  const commands: Wire[] = [];
  const respond = (status: number, data: unknown) =>
    Promise.resolve({ ok: status < 300, status, json: async () => ({ data }) } as Response);
  vi.stubGlobal("fetch", vi.fn((url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/embed-config")) return Promise.reject(new Error("no embed-config"));
    if (u.includes("/api/hooks/")) {
      return respond(202, {
        executionId: "e1",
        status: "pending",
        interaction: { token: "iext_1", expiresAt: new Date(Date.now() + 3_600_000).toISOString(), endpoints: ENDPOINTS },
      });
    }
    if (u.includes("/interact")) {
      commands.push(JSON.parse(String(init?.body ?? "{}")) as Wire);
      return respond(202, {});
    }
    if (!snapshot) return respond(200, { id: "e1", status: "running", currentNode: null, context: null });
    return respond(200, {
      id: "e1",
      status: "waiting_for_input",
      context: {
        interactionType: "ai_conversation",
        waitingNodeId: snapshot.nodeId,
        conversationThread: threadOf(snapshot.turns),
        nodeOutput: {},
      },
    });
  }));
  const sources: ControllableEventSource[] = [];
  vi.stubGlobal("EventSource", class {
    constructor() {
      const es = new ControllableEventSource();
      sources.push(es);
      return es as unknown as this;
    }
  } as unknown as typeof EventSource);
  /** 이벤트를 하나씩 보낸다. 듣는 쪽이 없는 이름은 실제 EventSource 처럼 버려진다. */
  const emit = (...events: Array<[string, Wire]>) => {
    for (const [name, data] of events) {
      act(() => sources.at(-1)?.listeners[name]?.({ data: JSON.stringify(data) } as MessageEvent));
    }
  };
  return { emit, commands, sources };
}

function boot() {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "http://host.test",
        data: { type: "wc:boot", payload: { apiBase: API_BASE, triggerEndpointPath: "t1", profile: {} } },
      }),
    );
  });
}

/** 새 대화를 시작해 스트림을 연다. */
async function startLive() {
  const server = installServer(null);
  const { result } = renderHook(() => useWidget());
  boot();
  await waitFor(() => expect(result.current.config).not.toBeNull());
  act(() => result.current.actions.open());
  await waitFor(() => expect(server.sources).toHaveLength(1));
  return { ...server, result };
}

/** 저장된 세션으로 새로고침한다. 스트림이 열리면 돌려주고 재전송은 부르는 쪽이 `emit` 으로 흉내 낸다. */
async function reload(snapshot: { nodeId: string; turns: Wire[] } | null, { open = true } = {}) {
  saveSession("t1", {
    executionId: "e1",
    token: "iext_1",
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    endpoints: ENDPOINTS,
    apiBase: API_BASE,
    userId: null,
  });
  const server = installServer(snapshot);
  const { result } = renderHook(() => useWidget());
  boot();
  await waitFor(() => expect(server.sources).toHaveLength(1));
  if (open) act(() => result.current.actions.open());
  return { ...server, result };
}

type Shown = ReturnType<typeof useWidget>["state"]["messages"][number];
/** 화면에 보이는 순서대로 한 줄씩. 표시물은 그린 글을 `[글]` 로 적는다. */
const shown = (messages: Shown[]) =>
  messages.map((m) => {
    const rendered = (m.presentations ?? []).map((p) => `[${(p.output as { rendered?: string }).rendered}]`).join("");
    return `${m.role}: ${m.text}${rendered}`;
  });

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ASK = turn("ai_user", SOP, "배송이 언제 와요", 10);
const NOTICE = template("상담 시간은 9시부터예요", 12);

describe("표시 노드 결과 — 라이브", () => {
  it("고정 문구 템플릿은 오는 즉시 보이고 다음 입력 대기 뒤에도 한 번만 남는다", async () => {
    const { emit, result } = await startLive();
    emit(waiting(SOP, [], 1));
    act(() => result.current.actions.submitMessage("배송이 언제 와요"));
    emit(userMessage(SOP, "배송이 언제 와요", 10), resumed(11), NOTICE);
    const expected = ["user: 배송이 언제 와요", "assistant: [상담 시간은 9시부터예요]"];
    expect(shown(result.current.state.messages)).toEqual(expected);

    emit(waiting(SOP, [ASK], 13));
    expect(shown(result.current.state.messages)).toEqual(expected);
  });

  it("단일 턴 AI 에이전트의 답과 글이 다른 템플릿은 모두 제 순서로 남는다", async () => {
    const { emit, result } = await startLive();
    emit(waiting(SOP, [], 1));
    act(() => result.current.actions.submitMessage("배송이 언제 와요"));
    emit(userMessage(SOP, "배송이 언제 와요", 10), resumed(11), template("내일 도착해요", 14));
    const answered = [ASK, turn("ai_assistant", ANSWER, "내일쯤 받으실 거예요", 13)];
    emit(waiting(SOP, answered, 15));
    expect(shown(result.current.state.messages)).toEqual([
      "user: 배송이 언제 와요",
      "assistant: 내일쯤 받으실 거예요",
      "assistant: [내일 도착해요]",
    ]);

    // 그다음 턴이 끝나 스레드가 길어져도 표시물은 그 자리에 있다.
    act(() => result.current.actions.submitMessage("고마워요"));
    emit(userMessage(SOP, "고마워요", 20), aiMessage(SOP, "또 물어보세요", 22));
    emit(
      waiting(
        SOP,
        [...answered, turn("ai_user", SOP, "고마워요", 20), turn("ai_assistant", SOP, "또 물어보세요", 21)],
        23,
      ),
    );
    expect(shown(result.current.state.messages)).toEqual([
      "user: 배송이 언제 와요",
      "assistant: 내일쯤 받으실 거예요",
      "assistant: [내일 도착해요]",
      "user: 고마워요",
      "assistant: 또 물어보세요",
    ]);
  });
});

/** 단일 턴 AI 에이전트의 답을 그대로 넣은 템플릿. 채팅 채널에도 답을 보이려고 두는 구성이다. */
describe("답을 그대로 넣은 템플릿", () => {
  const REPLY = "내일 도착해요";
  const ANSWERED = [ASK, turn("ai_assistant", ANSWER, REPLY, 13)];
  const once = ["user: 배송이 언제 와요", `assistant: ${REPLY}`];

  it("먼저 온 템플릿은 다음 입력 대기에 같은 답이 실려 오면 답만 남긴다", async () => {
    const { emit, result } = await startLive();
    emit(waiting(SOP, [], 1));
    act(() => result.current.actions.submitMessage("배송이 언제 와요"));
    emit(userMessage(SOP, "배송이 언제 와요", 10), resumed(11), template(REPLY, 14));
    expect(shown(result.current.state.messages)).toEqual(["user: 배송이 언제 와요", `assistant: [${REPLY}]`]);

    emit(waiting(SOP, ANSWERED, 15));
    expect(shown(result.current.state.messages)).toEqual(once);
  });

  it("새로고침 뒤 다시 온 템플릿도 그리지 않는다", async () => {
    const { emit, result } = await reload({ nodeId: SOP, turns: ANSWERED });
    await waitFor(() => expect(result.current.state.messages).toHaveLength(2));
    emit(waiting(SOP, [], 1), userMessage(SOP, "배송이 언제 와요", 10), resumed(11), template(REPLY, 14));
    expect(shown(result.current.state.messages)).toEqual(once);
    emit(waiting(SOP, ANSWERED, 15));
    expect(shown(result.current.state.messages)).toEqual(once);
  });

  it("고객이 다시 물어 같은 답이 또 나오면 물을 때마다 한 번씩 보인다", async () => {
    const { emit, result } = await startLive();
    emit(waiting(SOP, [], 1));
    act(() => result.current.actions.submitMessage("배송이 언제 와요"));
    emit(userMessage(SOP, "배송이 언제 와요", 10), resumed(11), template(REPLY, 14), waiting(SOP, ANSWERED, 15));
    act(() => result.current.actions.submitMessage("언제 온다고요"));
    emit(userMessage(SOP, "언제 온다고요", 20), resumed(21), template(REPLY, 24));
    // 두 번째 답은 아직 스레드에 없다. 앞의 답은 다른 질문의 것이라 템플릿을 보인다.
    expect(shown(result.current.state.messages)).toEqual([...once, "user: 언제 온다고요", `assistant: [${REPLY}]`]);

    emit(waiting(SOP, [...ANSWERED, turn("ai_user", SOP, "언제 온다고요", 20), turn("ai_assistant", ANSWER, REPLY, 23)], 25));
    expect(shown(result.current.state.messages)).toEqual([...once, "user: 언제 온다고요", `assistant: ${REPLY}`]);
  });

  it("접힌 채 받으면 읽지 않음 수가 한 번만 오른다", async () => {
    const { emit, result } = await startLive();
    emit(waiting(SOP, [], 1));
    act(() => result.current.actions.submitMessage("배송이 언제 와요"));
    act(() => result.current.actions.close());
    emit(userMessage(SOP, "배송이 언제 와요", 10), resumed(11), template(REPLY, 14), waiting(SOP, ANSWERED, 15));
    expect(result.current.state.unread).toBe(1);
  });

  it("이벤트로 먼저 온 답을 넣은 템플릿은 처음부터 그리지 않고 읽지 않음 수도 올리지 않는다", async () => {
    const { emit, result } = await startLive();
    emit(waiting(ANSWER, [], 1));
    act(() => result.current.actions.submitMessage("배송이 언제 와요"));
    act(() => result.current.actions.close());
    emit(userMessage(ANSWER, "배송이 언제 와요", 10), aiMessage(ANSWER, REPLY, 12), resumed(13), template(REPLY, 14));
    expect(shown(result.current.state.messages)).toEqual(once);
    expect(result.current.state.unread).toBe(1);
  });
});

describe("표시 노드 결과 — 새로고침 뒤 재전송", () => {
  const THREAD = [
    ASK,
    turn("ai_assistant", ANSWER, "내일쯤 받으실 거예요", 13),
    turn("ai_user", SOP, "고마워요", 20),
    turn("ai_assistant", SOP, "또 물어보세요", 21),
  ];
  const REPLAY: Array<[string, Wire]> = [
    waiting(SOP, [], 1),
    userMessage(SOP, "배송이 언제 와요", 10),
    resumed(11),
    template("내일 도착해요", 14),
    waiting(SOP, THREAD.slice(0, 2), 15),
    userMessage(SOP, "고마워요", 20),
    aiMessage(SOP, "또 물어보세요", 22),
    waiting(SOP, THREAD, 23),
  ];

  it("버퍼에 남은 표시물은 대화의 제 순서에 들어가고 이미 복원한 답은 다시 붙지 않는다", async () => {
    const { emit, result } = await reload({ nodeId: SOP, turns: THREAD });
    await waitFor(() => expect(result.current.state.messages).toHaveLength(4));
    emit(...REPLAY);
    expect(shown(result.current.state.messages)).toEqual([
      "user: 배송이 언제 와요",
      "assistant: 내일쯤 받으실 거예요",
      "assistant: [내일 도착해요]",
      "user: 고마워요",
      "assistant: 또 물어보세요",
    ]);
    expect(result.current.state.phase).toBe("awaiting_user_message");
  });

  it("재전송된 답이 복원한 대화 뒤에 한 번 더 붙지 않는다(표시 노드가 없는 대화)", async () => {
    const thread = [ASK, turn("ai_assistant", SOP, "내일 도착해요", 11)];
    const { emit, result } = await reload({ nodeId: SOP, turns: thread });
    await waitFor(() => expect(result.current.state.messages).toHaveLength(2));
    emit(
      waiting(SOP, [], 1),
      userMessage(SOP, "배송이 언제 와요", 10),
      aiMessage(SOP, "내일 도착해요", 12),
      waiting(SOP, thread, 13),
    );
    expect(shown(result.current.state.messages)).toEqual(["user: 배송이 언제 와요", "assistant: 내일 도착해요"]);
  });

  it("스레드에 시각이 없어 순서를 알 수 없으면 표시물을 그리지 않는다", async () => {
    const untimed = THREAD.map((t) => ({ ...t, timestamp: undefined }));
    const { emit, result } = await reload({ nodeId: SOP, turns: untimed });
    await waitFor(() => expect(result.current.state.messages).toHaveLength(4));
    emit(template("내일 도착해요", 14), waiting(SOP, untimed, 23));
    expect(shown(result.current.state.messages)).toEqual([
      "user: 배송이 언제 와요",
      "assistant: 내일쯤 받으실 거예요",
      "user: 고마워요",
      "assistant: 또 물어보세요",
    ]);
  });

  it("접힌 채 새로고침하면 이미 지나간 메시지로 읽지 않음 수를 올리지 않는다", async () => {
    const { emit, result } = await reload({ nodeId: SOP, turns: THREAD }, { open: false });
    await waitFor(() => expect(result.current.state.messages).toHaveLength(4));
    emit(...REPLAY);
    expect(result.current.state.unread).toBe(0);
  });
});

describe("첫 턴 도중 새로고침 — 지나간 입력 대기", () => {
  it.each<[string, Array<[string, Wire]>]>([
    ["고객 메시지로 끝난 대기", [waiting(SOP, [], 1), userMessage(SOP, "환불해 주세요", 10), resumed(11)]],
    ["첫 턴 도중의 대기(재개 이벤트가 아직 없다)", [waiting(SOP, [], 1), userMessage(SOP, "환불해 주세요", 10)]],
    [
      "버튼으로 끝난 대기",
      [
        waiting("n-buttons", [], 1, {
          interactionType: "buttons",
          buttonConfig: { buttons: [{ buttonId: "b1", label: "상담" }] },
        }),
        resumed(11),
      ],
    ],
  ])("%s 는 재전송돼도 입력을 열어 두지 않는다", async (_name, replay) => {
    const { emit, result } = await reload(null);
    emit(...replay);
    expect(result.current.state.phase).toBe("streaming");
    expect(result.current.state.pending).toBeNull();
  });

  it("복원한 대기보다 앞선 대기가 재전송돼도 지금 기다리는 노드를 바꾸지 않는다", async () => {
    const thread = [ASK, turn("ai_assistant", SOP, "내일 도착해요", 11)];
    const { emit, result } = await reload({ nodeId: "n-sop-2", turns: thread });
    await waitFor(() => expect(result.current.state.phase).toBe("awaiting_user_message"));
    emit(waiting(SOP, [], 1));
    expect(result.current.state.pending?.nodeId).toBe("n-sop-2");
  });

  it("복원한 대기보다 앞선 시각의 `user_message` · `resumed` 가 재전송돼도 입력을 닫지 않는다", async () => {
    const thread = [ASK, turn("ai_assistant", SOP, "내일 도착해요", 11)];
    const { emit, result } = await reload({ nodeId: SOP, turns: thread });
    await waitFor(() => expect(result.current.state.phase).toBe("awaiting_user_message"));
    emit(userMessage(SOP, "배송이 언제 와요", 10));
    expect(result.current.state.phase).toBe("awaiting_user_message");
    emit(resumed(9));
    expect(result.current.state.phase).toBe("awaiting_user_message");
    expect(result.current.state.pending?.nodeId).toBe(SOP);
  });

  it("다음 노드가 기다리기 시작하면 다시 연다", async () => {
    const { emit, result } = await reload(null);
    emit(waiting(SOP, [], 1), userMessage(SOP, "환불해 주세요", 10), resumed(11));
    emit(waiting("n-sop-2", [turn("ai_user", SOP, "환불해 주세요", 10)], 14));
    expect(result.current.state.phase).toBe("awaiting_user_message");
    expect(result.current.state.pending?.nodeId).toBe("n-sop-2");
  });
});

describe("단일 턴 AI 에이전트가 고객 메시지를 사용자 프롬프트로 받을 때", () => {
  it.each<[string, string[]]>([
    ["한 건", ["오늘 날씨 어때요"]],
    ["두 건을 합친 글", ["오늘 날씨 어때요", "우산이 필요할까요"]],
  ])("%s 을 다시 쌓은 항목은 고객 말풍선으로 또 보이지 않는다", async (_name, asked) => {
    const { emit, result } = await startLive();
    emit(waiting(SOP, [], 1));
    const thread: Wire[] = [];
    asked.forEach((text, i) => {
      act(() => result.current.actions.submitMessage(text));
      thread.push(turn("ai_user", SOP, text, 10 * (i + 1)));
      emit(userMessage(SOP, text, 10 * (i + 1)));
      if (i < asked.length - 1) {
        thread.push(turn("ai_assistant", SOP, "다시 말씀해 주시겠어요", 10 * (i + 1) + 1));
        emit(aiMessage(SOP, "다시 말씀해 주시겠어요", 10 * (i + 1) + 2), waiting(SOP, [...thread], 10 * (i + 1) + 3));
      }
    });
    thread.push(turn("ai_user", ANSWER, asked.join("\n"), 31), turn("ai_assistant", ANSWER, "맑아요", 32));
    emit(resumed(30), waiting(SOP, thread, 34));

    const users = result.current.state.messages.filter((m) => m.role === "user").map((m) => m.text);
    expect(users).toEqual(asked);
    expect(result.current.state.messages.at(-1)?.text).toBe("맑아요");
  });

  it("그 노드가 직접 기다려 받은 메시지는 앞 메시지와 글이 같아도 남긴다", async () => {
    const { emit, result } = await startLive();
    emit(waiting(SOP, [], 1));
    act(() => result.current.actions.submitMessage("오늘 날씨 어때요"));
    const asked = turn("ai_user", SOP, "오늘 날씨 어때요", 10);
    emit(userMessage(SOP, "오늘 날씨 어때요", 10), resumed(11), waiting(ANSWER, [asked], 12));
    act(() => result.current.actions.submitMessage("오늘 날씨 어때요"));
    emit(userMessage(ANSWER, "오늘 날씨 어때요", 20), aiMessage(ANSWER, "맑아요", 22), resumed(23));
    const thread = [asked, turn("ai_user", ANSWER, "오늘 날씨 어때요", 20), turn("ai_assistant", ANSWER, "맑아요", 21)];
    emit(waiting("n-next", thread, 24));
    expect(shown(result.current.state.messages)).toEqual([
      "user: 오늘 날씨 어때요",
      "user: 오늘 날씨 어때요",
      "assistant: 맑아요",
    ]);
  });
});
