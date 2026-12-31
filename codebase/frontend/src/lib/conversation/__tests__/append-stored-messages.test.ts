import { describe, it, expect } from "vitest";
import {
  appendStoredMessages,
  timelineMessages,
  type AppliedConversation,
} from "../append-stored-messages";
import {
  messagesToConversationItems,
  type PresentationPayload,
  type RawMessage,
} from "../conversation-utils";
import type { ConversationItem } from "@/lib/stores/execution-store";

/**
 * CLE-EXEC-HYDRATION 「저장된 대화의 새 턴」. 화면의 대화를 두고 저장된 대화에서 아직 반영하지 않은
 * 메시지만 뒤에 붙이는 규칙을 표의 행과 합치기 규칙마다 확인한다.
 */

const u = (content: string): RawMessage => ({ role: "user", content });
const a = (content: string): RawMessage => ({ role: "assistant", content });
const call = (id: string, name = "kb_search"): RawMessage => ({
  role: "assistant",
  content: "",
  toolCalls: [{ id, name, arguments: "{}" }],
});
const result = (id: string, content = '{"ok":true}'): RawMessage => ({
  role: "tool",
  toolCallId: id,
  content,
});
const injected = (message: RawMessage): RawMessage => ({
  ...message,
  source: "injected",
});

function stored(
  messages: RawMessage[],
  extra: {
    status?: string;
    presentations?: PresentationPayload[];
    turnDebug?: unknown[];
    error?: { code: string; message: string; details?: Record<string, unknown> };
  } = {},
) {
  return {
    config: {},
    output: {
      result: {
        messages,
        ...(extra.presentations ? { presentations: extra.presentations } : {}),
      },
      ...(extra.error ? { error: extra.error } : {}),
    },
    meta: {
      interactionType: "ai_conversation",
      ...(extra.turnDebug ? { turnDebug: extra.turnDebug } : {}),
    },
    status: extra.status ?? "waiting_for_input",
  };
}

const user = (
  content: string,
  turnIndex: number,
  extra: Partial<ConversationItem> = {},
): ConversationItem => ({ type: "user", content, turnIndex, ...extra });
const ai = (
  content: string,
  turnIndex: number,
  extra: Partial<ConversationItem> = {},
): ConversationItem => ({ type: "assistant", content, turnIndex, ...extra });

const form = (toolCallId: string): PresentationPayload => ({
  type: "form",
  toolCallId,
  renderedAt: "2026-12-24T00:00:00.000Z",
  payload: { fields: [] },
});

/** 항목을 「유형:글:턴 번호」로 줄여 순서와 번호를 한눈에 견준다. */
const outline = (items: readonly ConversationItem[]) =>
  items.map((item) => `${item.type}:${item.content}:${item.turnIndex}`);

const TURN1_ITEMS = [user("안녕", 1), ai("반가워요", 1)];
const TURN1 = [u("안녕"), a("반가워요")];
const TURN1_APPLIED: AppliedConversation = {
  kind: "after",
  messages: TURN1,
  itemCount: 2,
};

describe("appendStoredMessages — 붙이는 메시지", () => {
  it("화면이 비어 있으면 저장된 메시지를 모두 붙인다(주입한 메시지 포함)", () => {
    const next = appendStoredMessages(
      [],
      { kind: "all" },
      stored([injected(u("앞 노드")), ...TURN1]),
    );

    expect(outline(next.items)).toEqual([
      "user:앞 노드:1",
      "user:안녕:1",
      "assistant:반가워요:1",
    ]);
    expect(next.appended).toBe(true);
    expect(next.itemCount).toBe(3);
  });

  // 출처 접두가 붙은 주입 메시지는 카드 항목(`presentation`)이 된다. 턴 번호를 세거나 화면의 사용자 메시지와
  // 짝지을 때는 주입된 사용자 메시지와 똑같이 빠져야 한다.
  it("출처 접두가 붙은 주입 메시지가 있어도 턴 번호와 짝짓기가 같다", () => {
    const merge = (injectedText: string) =>
      appendStoredMessages(
        [
          {
            type: "user",
            content: "안녕",
            turnIndex: 1,
            timestamp: "2026-12-24T00:00:00.000Z",
            optimisticPending: true,
          },
        ],
        { kind: "newRow", itemCount: 0 },
        stored([
          injected(u(injectedText)),
          ...TURN1,
          injected(u(injectedText)),
          u("둘째"),
          a("네"),
        ]),
      ).items;

    const withPrefix = merge("[from 폼] clicked: 안녕");
    expect(withPrefix).toEqual(merge("앞 노드"));
    expect(outline(withPrefix)).toEqual([
      "user:안녕:1",
      "assistant:반가워요:1",
      "user:둘째:2",
      "assistant:네:2",
    ]);

    const all = appendStoredMessages(
      [],
      { kind: "all" },
      stored([injected(u("[from 폼] clicked: 안녕")), ...TURN1]),
    );
    expect(outline(all.items)).toEqual([
      "presentation:clicked: 안녕:0",
      "user:안녕:1",
      "assistant:반가워요:1",
    ]);
  });

  it("적어 둔 목록 뒤의 메시지만 붙이고 보이던 항목은 같은 객체로 둔다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      TURN1_APPLIED,
      stored([...TURN1, u("다음"), a("답변")]),
    );

    expect(outline(next.items)).toEqual([
      "user:안녕:1",
      "assistant:반가워요:1",
      "user:다음:2",
      "assistant:답변:2",
    ]);
    expect(next.items[0]).toBe(TURN1_ITEMS[0]);
    expect(next.items[1]).toBe(TURN1_ITEMS[1]);
    expect(next.messages).toHaveLength(4);
    expect(next.itemCount).toBe(4);
  });

  it("같은 대화를 다시 받으면 목록을 그대로 돌려준다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      TURN1_APPLIED,
      stored(TURN1),
    );

    expect(next.appended).toBe(false);
    expect(next.items).toBe(TURN1_ITEMS);
  });

  it("반영한 목록보다 짧은 옛 저장본이면 아무것도 붙이지 않는다", () => {
    const prev = [...TURN1_ITEMS, user("다음", 2)];
    const next = appendStoredMessages(
      prev,
      { kind: "after", messages: [...TURN1, u("다음")], itemCount: 3 },
      stored(TURN1),
    );

    expect(next.appended).toBe(false);
    expect(next.items).toBe(prev);
  });

  it("메모리 압축으로 앞쪽이 지워졌어도 이어지는 자리를 찾고 턴 번호를 화면에 이어서 매긴다", () => {
    const prev = [
      user("하나", 1),
      ai("답 하나", 1),
      user("둘", 2),
      ai("답 둘", 2),
    ];
    const next = appendStoredMessages(
      prev,
      {
        kind: "after",
        messages: [u("하나"), a("답 하나"), u("둘"), a("답 둘")],
        itemCount: 4,
      },
      stored([u("둘"), a("답 둘"), u("셋"), a("답 셋")]),
    );

    expect(outline(next.items)).toEqual([
      ...outline(prev),
      "user:셋:3",
      "assistant:답 셋:3",
    ]);
  });

  it("압축으로 겹치는 메시지가 하나도 남지 않았으면 전부 붙인다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      TURN1_APPLIED,
      stored([u("셋"), a("답 셋")]),
    );

    expect(outline(next.items).slice(2)).toEqual([
      "user:셋:2",
      "assistant:답 셋:2",
    ]);
  });

  it("같은 글이 되풀이돼도 가장 길게 겹치는 자리에서 이어 붙인다", () => {
    const prev = [user("네", 1), ai("좋아요", 1), user("네", 2), ai("좋아요", 2)];
    const known = [u("네"), a("좋아요"), u("네"), a("좋아요")];
    const next = appendStoredMessages(
      prev,
      { kind: "after", messages: known, itemCount: 4 },
      stored([...known, u("네"), a("좋아요")]),
    );

    expect(next.items).toHaveLength(6);
    expect(outline(next.items).slice(4)).toEqual(["user:네:3", "assistant:좋아요:3"]);
  });

  it("폼을 제출해 도구 결과가 그 자리에서 바뀌어도 toolCallId 로 같은 메시지로 본다", () => {
    const before = [u("신청"), call("f1", "render_form"), result("f1", '{"type":"pending"}')];
    const prev = [
      user("신청", 1),
      ai("", 1),
      { type: "tool", content: "render_form", turnIndex: 1, toolCallId: "f1" },
    ] as ConversationItem[];
    const next = appendStoredMessages(
      prev,
      { kind: "after", messages: before, itemCount: 3 },
      stored([
        before[0],
        before[1],
        result("f1", '{"type":"form_submitted"}'),
        a("접수했어요"),
      ]),
    );

    expect(outline(next.items).slice(3)).toEqual(["assistant:접수했어요:1"]);
  });

  it("글이 비어 있어도 부른 도구가 다르면 다른 메시지로 보고 붙인다", () => {
    // 도구 결과가 오기 전에 끊긴 화면이다. 호출 ID 를 견주지 않으면 t1 과 t2 를 부른 메시지가 겹친 것으로 보인다.
    const messages = [u("주문 조회"), call("t1")];
    const prev = messagesToConversationItems(messages);
    const next = appendStoredMessages(
      prev,
      { kind: "after", messages, itemCount: prev.length },
      stored([call("t2"), result("t2"), a("배송 중입니다")]),
    );

    expect(
      next.items.slice(prev.length).map((item) => item.toolCallId ?? item.content),
    ).toEqual(["", "t2", "배송 중입니다"]);
  });

  describe("앞 행의 에러 줄", () => {
    const errorLine: ConversationItem = {
      type: "system_error",
      content: "오류",
      turnIndex: 0,
    };
    // 에러 줄은 화면에만 더해졌거나(`itemCount` 밖) 대화를 바꿀 때 함께 들어왔다(`itemCount` 안).
    describe.each([
      { at: "화면에만 더해진", itemCount: TURN1_ITEMS.length },
      { at: "반영한 항목에 든", itemCount: TURN1_ITEMS.length + 1 },
    ])("$at 에러 줄", ({ itemCount }) => {
      const after = { kind: "after" as const, messages: TURN1, itemCount };
      it.each<{
        name: string;
        applied: AppliedConversation;
        marked: true | undefined;
      }>([
        {
          name: "실패한 턴을 재시도한 행의 턴을 붙이면 표시한다",
          applied: { ...after, retriesFailedTurn: true },
          marked: true,
        },
        {
          name: "새로 시작한 행의 턴을 붙이면 표시한다",
          applied: { kind: "newRow", itemCount },
          marked: true,
        },
        {
          name: "같은 행의 다음 턴을 붙이면 표시하지 않는다",
          applied: after,
          marked: undefined,
        },
      ])("$name", ({ applied, marked }) => {
        const line = appendStoredMessages(
          [...TURN1_ITEMS, errorLine],
          applied,
          stored([...TURN1, u("다음"), a("답변")]),
        ).items.find((item) => item.type === "system_error");

        // 에러 줄이 사라져도 표시가 없는 것으로 보이므로 줄이 남았는지 먼저 본다.
        expect(line).toBeDefined();
        expect(line?.isFromOtherRow).toBe(marked);
      });
    });
  });

  describe("실패한 턴을 재시도한 행", () => {
    const afterFailedTurn = (messages: RawMessage[]) => {
      const prev = messagesToConversationItems(messages);
      return {
        prev,
        applied: {
          kind: "after",
          messages,
          itemCount: prev.length,
          retriesFailedTurn: true,
        } satisfies AppliedConversation,
      };
    };
    const addedTo = (
      prev: ConversationItem[],
      { items }: { items: ConversationItem[] },
    ) =>
      items
        .slice(prev.length)
        .map((item) => item.toolCallId ?? `${item.type}:${item.content}`);

    it("실패한 턴과 다른 도구를 불렀으면 고객 메시지 뒤부터 붙인다", () => {
      const { prev, applied } = afterFailedTurn([
        u("안녕"),
        a("안녕하세요"),
        u("주문 조회"),
        call("t1"),
        result("t1"),
      ]);
      const appended = appendStoredMessages(
        prev,
        applied,
        stored([
          u("안녕"),
          a("안녕하세요"),
          u("주문 조회"),
          call("t2"),
          result("t2"),
          a("배송 중입니다"),
        ]),
      );

      expect(addedTo(prev, appended)).toEqual([
        "assistant:",
        "t2",
        "assistant:배송 중입니다",
      ]);
      expect(appended.items.slice(0, prev.length)).toEqual(prev);
    });

    it("도구 없이 바로 답했어도 고객 메시지를 되풀이하지 않는다", () => {
      const { prev, applied } = afterFailedTurn([
        u("주문 조회"),
        call("t1"),
        result("t1"),
      ]);

      expect(
        addedTo(
          prev,
          appendStoredMessages(
            prev,
            applied,
            stored([u("주문 조회"), a("배송 중입니다")]),
          ),
        ),
      ).toEqual(["assistant:배송 중입니다"]);
    });

    it("폼을 제출한 턴이면 제출 결과까지 맞추고 그 뒤부터 붙인다", () => {
      const submitted = [u("환불"), call("form", "render_form"), result("form")];
      const { prev, applied } = afterFailedTurn([
        ...submitted,
        call("t1"),
        result("t1"),
      ]);

      expect(
        addedTo(
          prev,
          appendStoredMessages(
            prev,
            applied,
            stored([...submitted, call("t2"), result("t2"), a("접수했습니다")]),
          ),
        ),
      ).toEqual(["assistant:", "t2", "assistant:접수했습니다"]);
    });

    it("앞쪽 메시지가 압축으로 지워졌고 같은 글이 되풀이돼도 마지막 고객 메시지에 맞춘다", () => {
      const { prev, applied } = afterFailedTurn([
        u("네"),
        a("더 필요한 것이 있나요?"),
        u("네"),
        call("t1"),
        result("t1"),
      ]);

      expect(
        addedTo(
          prev,
          appendStoredMessages(
            prev,
            applied,
            stored([u("네"), call("t2"), result("t2"), a("도와드릴게요")]),
          ),
        ),
      ).toEqual(["assistant:", "t2", "assistant:도와드릴게요"]);
    });

    it("마지막 고객 메시지까지 겹치지 않으면 전부 붙인다", () => {
      const { prev, applied } = afterFailedTurn([u("안녕"), a("안녕하세요")]);

      expect(
        addedTo(
          prev,
          appendStoredMessages(
            prev,
            applied,
            stored([u("다른 대화"), a("새 답")]),
          ),
        ),
      ).toEqual(["user:다른 대화", "assistant:새 답"]);
    });
  });

  it("시스템 메시지는 항목으로도 목록으로도 옮기지 않는다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      TURN1_APPLIED,
      stored([{ role: "system", content: "지시" }, ...TURN1, u("다음"), a("답변")]),
    );

    expect(next.items).toHaveLength(4);
    expect(next.messages.map((m) => m.role)).not.toContain("system");
  });

  it("새 노드 실행 행이면 주입한 메시지를 빼고 모두 붙인다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      { kind: "newRow", itemCount: 2 },
      stored([injected(u("안녕")), injected(a("반가워요")), u("둘째 노드"), a("네")]),
    );

    expect(outline(next.items)).toEqual([
      ...outline(TURN1_ITEMS),
      "user:둘째 노드:2",
      "assistant:네:2",
    ]);
    // 목록에는 주입한 메시지도 남겨야 다음 응답에서 이어지는 자리를 찾는다.
    expect(next.messages).toHaveLength(4);
  });

  it("저장된 오류는 새 메시지 뒤에 한 번만 붙인다", () => {
    const failed = stored([...TURN1, u("다음")], {
      error: { code: "LLM_ERROR", message: "응답 실패", details: { retryable: true } },
    });
    const next = appendStoredMessages(TURN1_ITEMS, TURN1_APPLIED, failed);

    expect(outline(next.items).slice(2)).toEqual([
      "user:다음:2",
      "system_error:응답 실패:0",
    ]);
    expect(next.items[3].systemError).toMatchObject({
      code: "LLM_ERROR",
      message: "응답 실패",
      retryable: true,
    });
    expect(next.itemCount).toBe(4);

    const again = appendStoredMessages(
      next.items,
      { kind: "after", messages: next.messages, itemCount: next.itemCount },
      failed,
    );
    expect(again.items).toBe(next.items);
  });
});

describe("appendStoredMessages — 화면에만 더해진 항목", () => {
  it("보낸 메시지를 또 붙이지 않고 그 항목 뒤에 응답을 붙인다", () => {
    const sent = user("다음", 2, { optimisticPending: true, timestamp: "t" });
    const next = appendStoredMessages(
      [...TURN1_ITEMS, sent],
      TURN1_APPLIED,
      stored([...TURN1, u("다음"), a("답변")]),
    );

    expect(outline(next.items).slice(2)).toEqual(["user:다음:2", "assistant:답변:2"]);
    expect(next.items[2].timestamp).toBe("t");
    // 턴이 끝났으므로 뒤늦은 확인을 기다리지 않는다.
    expect(next.items[2].optimisticPending).toBeUndefined();
  });

  it("도구 항목은 저장된 항목으로 바꾸고 라이브 상태를 이어받는다", () => {
    const next = appendStoredMessages(
      [
        ...TURN1_ITEMS,
        user("찾아줘", 2),
        {
          type: "tool",
          content: "kb_search",
          turnIndex: 2,
          toolCallId: "t1",
          toolStatus: "error",
          durationMs: 12,
          error: "실패",
        },
      ],
      TURN1_APPLIED,
      stored([...TURN1, u("찾아줘"), call("t1"), result("t1"), a("못 찾았어요")]),
    );

    expect(next.items.map((item) => item.type)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(next.items[4]).toMatchObject({
      toolCallId: "t1",
      toolResult: { ok: true },
      toolStatus: "error",
      durationMs: 12,
      error: "실패",
    });
  });

  it("끝난 도구에 진행 중 표시를 이어받지 않는다", () => {
    const next = appendStoredMessages(
      [
        ...TURN1_ITEMS,
        {
          type: "tool",
          content: "kb_search",
          turnIndex: 2,
          toolCallId: "t1",
          toolStatus: "pending",
        },
      ],
      TURN1_APPLIED,
      stored([...TURN1, u("찾아줘"), call("t1"), result("t1"), a("찾았어요")]),
    );

    const tools = next.items.filter((item) => item.type === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0].toolStatus).toBeUndefined();
  });

  it("확인 카드에 답한 항목은 글이 달라도 순서로 짝짓고 저장된 글로 바꾼다", () => {
    const next = appendStoredMessages(
      [...TURN1_ITEMS, user("Confirm", 2, { viaCard: true, timestamp: "t" })],
      TURN1_APPLIED,
      stored([...TURN1, u("확인"), a("처리했어요")]),
    );

    expect(outline(next.items).slice(2)).toEqual(["user:확인:2", "assistant:처리했어요:2"]);
    expect(next.items[2].timestamp).toBe("t");
  });

  it("저장된 도구 상태가 있으면 라이브 상태보다 우선한다", () => {
    const next = appendStoredMessages(
      [
        ...TURN1_ITEMS,
        {
          type: "tool",
          content: "kb_search",
          turnIndex: 2,
          toolCallId: "t1",
          toolStatus: "error",
          durationMs: 1,
        },
      ],
      TURN1_APPLIED,
      stored([...TURN1, u("찾아줘"), call("t1"), result("t1"), a("찾았어요")], {
        turnDebug: [
          {
            turnIndex: 2,
            toolCalls: [{ toolCallId: "t1", status: "success", durationMs: 30 }],
          },
        ],
      }),
    );

    expect(next.items.find((item) => item.type === "tool")).toMatchObject({
      toolStatus: "success",
      durationMs: 30,
    });
  });

  it.each([
    ["직접 쓴 메시지", {}],
    ["확인 카드에 답한 항목", { viaCard: true }],
  ])("같은 글을 두 번 보냈고 하나만 처리됐으면 나머지를 남긴다: %s", (_label, extra) => {
    const next = appendStoredMessages(
      [
        ...TURN1_ITEMS,
        user("네", 2, { timestamp: "t1", ...extra }),
        user("네", 3, { timestamp: "t2", ...extra }),
      ],
      TURN1_APPLIED,
      stored([...TURN1, u("네"), a("답변")]),
    );

    expect(outline(next.items).slice(2)).toEqual([
      "user:네:2",
      "assistant:답변:2",
      "user:네:3",
    ]);
    expect(next.items.map((item) => item.timestamp).slice(2)).toEqual([
      "t1",
      undefined,
      "t2",
    ]);
  });

  it("확인 카드에 답한 항목은 뒤에 보낸 메시지의 자리와 짝짓지 않는다", () => {
    const next = appendStoredMessages(
      [
        ...TURN1_ITEMS,
        user("Confirm", 2, { viaCard: true }),
        user("다음", 3, { timestamp: "t" }),
      ],
      TURN1_APPLIED,
      stored([...TURN1, u("다음"), a("답변")]),
    );

    expect(outline(next.items).slice(2)).toEqual([
      "user:다음:2",
      "assistant:답변:2",
      "user:Confirm:3",
    ]);
    expect(next.items[2].timestamp).toBe("t");
  });

  it("재개 스냅샷이어도 확인 카드에 답한 항목은 확인을 기다리지 않는다", () => {
    const next = appendStoredMessages(
      [
        ...TURN1_ITEMS,
        user("Confirm", 2, { viaCard: true, optimisticPending: true }),
      ],
      TURN1_APPLIED,
      stored([...TURN1, u("확인")], { status: "resumed" }),
    );

    expect(outline(next.items).slice(2)).toEqual(["user:확인:2"]);
    expect(next.items[2].optimisticPending).toBeUndefined();
    expect(next.items[2].viaCard).toBeUndefined();
  });

  it("폼 제출 · 시스템 · 오류 항목은 새 메시지 앞에 둔다", () => {
    const next = appendStoredMessages(
      [
        ...TURN1_ITEMS,
        { type: "presentation", content: "폼 제출", turnIndex: 0 },
        { type: "system", content: "안내", turnIndex: 0 },
        { type: "system_error", content: "오류", turnIndex: 0 },
      ],
      TURN1_APPLIED,
      stored([...TURN1, a("접수했어요")]),
    );

    expect(outline(next.items).slice(2)).toEqual([
      "presentation:폼 제출:0",
      "system:안내:0",
      "system_error:오류:0",
      "assistant:접수했어요:1",
    ]);
    expect(next.itemCount).toBe(6);
  });

  it("앞에 짝지은 메시지가 있는 오류 항목은 그 메시지 바로 뒤에 둔다", () => {
    const next = appendStoredMessages(
      [
        ...TURN1_ITEMS,
        user("다음", 2),
        { type: "system_error", content: "오류", turnIndex: 0 },
      ],
      TURN1_APPLIED,
      stored([...TURN1, u("다음"), a("답변")]),
    );

    expect(outline(next.items).slice(2)).toEqual([
      "user:다음:2",
      "system_error:오류:0",
      "assistant:답변:2",
    ]);
  });

  it("아직 처리되지 않은 사용자 메시지는 뒤에 있던 항목과 함께 새 메시지 뒤로 옮긴다", () => {
    const next = appendStoredMessages(
      [
        ...TURN1_ITEMS,
        user("다음", 2),
        user("아직", 3, { optimisticPending: true }),
        {
          type: "tool",
          content: "kb_search",
          turnIndex: 3,
          toolCallId: "t9",
          toolStatus: "pending",
        },
      ],
      TURN1_APPLIED,
      stored([...TURN1, u("다음"), a("답변")]),
    );

    expect(outline(next.items).slice(2)).toEqual([
      "user:다음:2",
      "assistant:답변:2",
      "user:아직:3",
      "tool:kb_search:3",
    ]);
    // 옮긴 항목은 아직 반영한 것이 아니다. 다음 응답에서 다시 짝을 찾는다.
    expect(next.itemCount).toBe(4);
    expect(next.items[4].optimisticPending).toBe(true);
  });

  it("옮긴 사용자 메시지의 턴 번호는 새 메시지 뒤로 다시 매긴다", () => {
    const next = appendStoredMessages(
      [...TURN1_ITEMS, user("아직", 2)],
      TURN1_APPLIED,
      stored([...TURN1, u("다른 탭"), a("답변")]),
    );

    expect(outline(next.items).slice(2)).toEqual([
      "user:다른 탭:2",
      "assistant:답변:2",
      "user:아직:3",
    ]);
  });

  it("재개 스냅샷에서는 짝지은 메시지 뒤의 진행 중 도구 항목을 그 뒤에 둔다", () => {
    const next = appendStoredMessages(
      [
        ...TURN1_ITEMS,
        user("찾아줘", 2, { optimisticPending: true }),
        {
          type: "tool",
          content: "kb_search",
          turnIndex: 2,
          toolCallId: "t1",
          toolStatus: "pending",
        },
      ],
      TURN1_APPLIED,
      stored([...TURN1, u("찾아줘")], { status: "resumed" }),
    );

    expect(outline(next.items).slice(2)).toEqual(["user:찾아줘:2", "tool:kb_search:2"]);
    expect(next.items[2].optimisticPending).toBe(true);
    expect(next.items[3].toolStatus).toBe("pending");
  });

  it("재개 스냅샷에서 붙인 사용자 메시지는 뒤늦은 확인과 맞출 수 있게 표시한다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      TURN1_APPLIED,
      stored([...TURN1, u("다른 탭")], { status: "resumed" }),
    );

    expect(next.items[2]).toMatchObject({
      type: "user",
      content: "다른 탭",
      optimisticPending: true,
    });
  });

  it.each([
    ["도구 호출", [call("t1")]],
    ["도구 결과", [call("t1"), result("t1")]],
  ])(
    "재개 스냅샷이어도 %s까지 저장된 사용자 메시지는 확인을 기다리지 않는다",
    (_label, handled) => {
      const next = appendStoredMessages(
        [...TURN1_ITEMS, user("찾아줘", 2, { optimisticPending: true })],
        TURN1_APPLIED,
        stored([...TURN1, u("찾아줘"), ...handled], { status: "resumed" }),
      );

      expect(next.items).toHaveLength(3 + handled.length);
      expect(next.items[2].content).toBe("찾아줘");
      expect(next.items[2].optimisticPending).toBeUndefined();
    },
  );

  it("앞서 반영한 항목에 카드 응답 표시만 남아 있어도 지운다", () => {
    const next = appendStoredMessages(
      [user("안녕", 1, { viaCard: true }), TURN1_ITEMS[1]],
      TURN1_APPLIED,
      stored([...TURN1, u("다음"), a("답변")]),
    );

    expect(next.items[0].viaCard).toBeUndefined();
  });

  it("턴이 끝난 응답을 붙이면 앞서 반영한 메시지의 확인 대기 표시도 지운다", () => {
    const next = appendStoredMessages(
      [...TURN1_ITEMS, user("다른 탭", 2, { optimisticPending: true })],
      { kind: "after", messages: [...TURN1, u("다른 탭")], itemCount: 3 },
      stored([...TURN1, u("다른 탭"), a("답변")]),
    );

    expect(next.items[2].optimisticPending).toBeUndefined();
    expect(outline(next.items).slice(2)).toEqual(["user:다른 탭:2", "assistant:답변:2"]);
  });
});

describe("appendStoredMessages — 그 턴의 presentations", () => {
  it("새로 붙인 마지막 AI 메시지에 붙인다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      TURN1_APPLIED,
      stored([...TURN1, u("신청"), a("폼이에요")], { presentations: [form("f1")] }),
    );

    expect(next.items[3].presentations).toEqual([form("f1")]);
    expect(next.items[1].presentations).toBeUndefined();
  });

  it("글은 이미 있고 폼만 없으면 그 AI 메시지에 붙인다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      TURN1_APPLIED,
      stored(TURN1, { presentations: [form("f1")] }),
    );

    expect(next.items[1]).toEqual({ ...TURN1_ITEMS[1], presentations: [form("f1")] });
    expect(next.items).toHaveLength(2);
    // 메시지를 더한 것은 아니므로 응답 대기 표시와 반영 위치는 건드리지 않는다.
    expect(next.appended).toBe(false);
  });

  it("폼만 붙일 때 화면에만 더해진 항목은 그대로 둔다", () => {
    const sent = user("다음", 2, { optimisticPending: true });
    const next = appendStoredMessages(
      [...TURN1_ITEMS, sent],
      TURN1_APPLIED,
      stored(TURN1, { presentations: [form("f1")] }),
    );

    expect(next.items).toHaveLength(3);
    expect(next.items[1].presentations).toEqual([form("f1")]);
    expect(next.items[2]).toBe(sent);
    expect(next.appended).toBe(false);
  });

  it("두 턴을 한꺼번에 붙이면 폼은 폼을 띄운 턴의 AI 메시지에 붙인다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      TURN1_APPLIED,
      stored(
        [
          ...TURN1,
          u("신청"),
          call("f1", "render_form"),
          result("f1", '{"ok":true,"type":"form_submitted"}'),
          a("접수했어요"),
        ],
        { presentations: [form("f1")] },
      ),
    );

    expect(outline(next.items).slice(2)).toEqual([
      "user:신청:2",
      "assistant::2",
      "tool:render_form:2",
      "assistant:접수했어요:2",
    ]);
    expect(next.items[3].presentations).toEqual([form("f1")]);
    expect(next.items[5].presentations).toBeUndefined();
  });

  it("새 행에 아직 AI 메시지가 없으면 저장된 폼을 앞 노드의 메시지에 붙이지 않는다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      { kind: "newRow", itemCount: 2 },
      stored([injected(u("안녕")), injected(a("반가워요")), u("둘째 노드")], {
        presentations: [form("f1")],
      }),
    );

    expect(outline(next.items).slice(2)).toEqual(["user:둘째 노드:2"]);
    expect(next.items.some((item) => item.presentations)).toBe(false);
  });

  it("화면에 이미 있는 폼은 또 붙이지 않는다", () => {
    const prev = [
      TURN1_ITEMS[0],
      { ...TURN1_ITEMS[1], presentations: [form("f1")] },
    ];
    const next = appendStoredMessages(
      prev,
      TURN1_APPLIED,
      stored(TURN1, { presentations: [form("f1")] }),
    );

    expect(next.items).toBe(prev);
  });
});

// 앞 노드는 아직 처리하지 못한 고객 메시지들을 줄바꿈으로 이어 다음 노드의 첫 메시지로 넘긴다(CLE-NODE-SOP-CARRY).
describe("appendStoredMessages — 앞 노드가 넘긴 고객 메시지", () => {
  const NEW_ROW: AppliedConversation = { kind: "newRow", itemCount: 2 };
  const sent = (content: string, extra: Partial<ConversationItem> = {}) =>
    user(content, 2, { optimisticPending: true, ...extra });

  it.each([
    ["마지막 메시지", "둘"],
    ["뒤의 메시지들을 이은 글", "안녕\n둘"],
  ])("%s이면 다시 붙이지 않고 응답만 붙인다", (_label, carried) => {
    const next = appendStoredMessages(
      [...TURN1_ITEMS, sent("둘")],
      NEW_ROW,
      stored([u(carried), a("네")]),
    );

    expect(outline(next.items)).toEqual([
      ...outline(TURN1_ITEMS),
      "user:둘:2",
      "assistant:네:2",
    ]);
    expect(next.items[2].optimisticPending).toBeUndefined();
    expect(next.itemCount).toBe(4);
    expect(next.messages).toHaveLength(2);
  });

  it("넘겨받은 메시지뿐이면 항목은 두고 반영 위치만 새 행으로 옮긴다", () => {
    const prev = [...TURN1_ITEMS, sent("둘")];
    const next = appendStoredMessages(
      prev,
      NEW_ROW,
      stored([u("안녕\n둘")], { status: "resumed" }),
    );

    expect(next.items).toEqual(
      prev.map((item) => ({ ...item, isFromOtherRow: true })),
    );
    // 새 배열이어야 호출자가 반영 위치를 옮긴다. 확인 대기를 남겨야 뒤늦은 `execution.user_message` 가 겹치지 않는다.
    expect(next.items).not.toBe(prev);
    expect(next.items[2].optimisticPending).toBe(true);
    expect(next).toMatchObject({ appended: true, itemCount: 3 });
    expect(next.messages).toHaveLength(1);
  });

  it("넘긴 메시지 뒤에 진행 중이던 도구는 저장된 도구와 짝짓는다", () => {
    const next = appendStoredMessages(
      [
        ...TURN1_ITEMS,
        sent("둘"),
        { type: "tool", content: "kb_search", toolCallId: "c1", turnIndex: 2, toolStatus: "pending" },
      ],
      NEW_ROW,
      stored([u("둘"), call("c1"), result("c1"), a("찾았어요")]),
    );

    expect(next.items.filter((item) => item.toolCallId === "c1")).toHaveLength(1);
    expect(next.items.filter((item) => item.type === "user")).toHaveLength(2);
    expect(next.items.at(-1)?.content).toBe("찾았어요");
  });

  it("화면에 남는 앞 행의 항목에만 다른 노드 실행의 것이라고 표시한다", () => {
    const next = appendStoredMessages(
      [...TURN1_ITEMS, sent("둘")],
      NEW_ROW,
      stored([u("둘"), a("네"), u("셋"), a("답")]),
    );
    expect(next.items.map((item) => item.isFromOtherRow)).toEqual([
      ...[...TURN1_ITEMS, "넘겨받은 메시지"].map(() => true),
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("앞 노드가 주입한 메시지는 고객 메시지로 세지 않는다", () => {
    const next = appendStoredMessages(
      [ai("주입 답", 0, { isInjected: true }), user("주입", 0, { isInjected: true })],
      NEW_ROW,
      stored([u("주입"), a("네")]),
    );
    expect(outline(next.items).slice(2)).toEqual(["user:주입:1", "assistant:네:1"]);
  });

  it.each([
    ["인사말", ai("어서 오세요", 1)],
    ["주입된 메시지", user("주입", 1, { isInjected: true })],
  ])("화면에 %s만 있으면 고객의 첫 메시지는 1번이다", (_label, shown) => {
    const next = appendStoredMessages(
      [shown],
      NEW_ROW,
      stored([u("안녕"), a("네"), u("둘"), a("답")]),
    );
    expect(outline(next.items).slice(1)).toEqual([
      "user:안녕:1",
      "assistant:네:1",
      "user:둘:2",
      "assistant:답:2",
    ]);
  });

  it.each([
    ["화면에 없는 글이 앞에 더 있는", "처음\n둘"],
    ["글의 뒷부분만 같은", "하나 둘"],
  ])("%s 메시지는 붙인다", (_label, carried) => {
    const next = appendStoredMessages(
      [...TURN1_ITEMS, user("둘", 2)],
      { kind: "newRow", itemCount: 3 },
      stored([u(carried), a("네")]),
    );
    expect(next.items.slice(3).map((item) => item.content)).toEqual([carried, "네"]);
  });

  it("앞 노드가 이미 답한 메시지와 글이 같으면 고객이 다시 보낸 것으로 보고 붙인다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      NEW_ROW,
      stored([u("안녕"), a("네")]),
    );
    expect(outline(next.items).slice(2)).toEqual(["user:안녕:2", "assistant:네:2"]);
  });

  it("앞 노드가 조건 포트로 나갔으면 응답이 있어도 넘긴 메시지를 다시 붙이지 않는다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      { ...NEW_ROW, leftByCondition: true },
      stored([u("안녕"), a("네")]),
    );
    // 같은 고객 메시지에 답한 것이라 턴 번호가 그 메시지와 같다.
    expect(outline(next.items)).toEqual([...outline(TURN1_ITEMS), "assistant:네:1"]);
  });

  it("앞 노드가 조건 포트로 나갔어도 글이 다르면 붙인다", () => {
    const next = appendStoredMessages(
      TURN1_ITEMS,
      { ...NEW_ROW, leftByCondition: true },
      stored([u("환불해 주세요"), a("네")]),
    );
    expect(next.items.slice(2).map((item) => item.content)).toEqual(["환불해 주세요", "네"]);
  });
});

// 붙이는 쪽은 `timelineMessages` 의 자리로 `messagesToConversationItems` 의 항목을 꺼낸다. 두 함수의 role
// 필터는 따로 있어서 한쪽만 바뀌면 타입 오류 없이 항목이 밀린다.
describe("timelineMessages — 항목 변환과 자리가 같다", () => {
  const messages: RawMessage[] = [
    { role: "system", content: "지시문" },
    injected(u("앞 노드 질문")),
    injected(a("앞 노드 답변")),
    u("찾아줘"),
    call("c1"),
    result("c1"),
    { role: "developer", content: "모르는 role" },
    a("찾았어요"),
    { role: "system", content: "요약" },
    u("고마워"),
    a("천만에요"),
  ];

  it("role 을 섞은 목록에서 길이와 순서(종류)가 같다", () => {
    const timeline = timelineMessages(messages);
    const items = messagesToConversationItems(messages);

    expect(items.map((item) => item.type)).toEqual(
      timeline.map((message) => message.role),
    );
    expect(items.map((item) => item.toolCallId)).toEqual(
      timeline.map((message) => message.toolCallId),
    );
    // 도구 항목의 `content` 는 도구 이름이라 글은 사용자 · AI 메시지만 견준다.
    expect(
      items.map(({ type, content }) => (type === "tool" ? type : content)),
    ).toEqual(
      timeline.map(({ role, content }) => (role === "tool" ? role : content)),
    );
  });
});
