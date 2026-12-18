/**
 * 노드 설정 패널 「정보」 탭의 최근 실행 결과에 보이는 에러 문구(CLE-UI-I18N-BACKEND 규칙 5).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { NodeSettingsPanel } from "../node-settings-panel";
import { ERROR_KO } from "@/lib/i18n/backend-labels";
import { useEditorStore } from "@/lib/stores/editor-store";
import { useExecutionStore } from "@/lib/stores/execution-store";
import { useLocaleStore } from "@/lib/stores/locale-store";

const MESSAGE = "boom";
// ERROR_KO 에 없는 합성 코드. 실제 코드를 쓰면 그 코드에 문구를 추가할 때 이 테스트가 깨진다.
const UNMAPPED_CODE = "UNMAPPED_TEST_CODE";

function renderInfoTab(locale: "ko" | "en", errorCode: string | undefined) {
  useLocaleStore.setState({ locale });
  useEditorStore.setState({
    nodes: [
      {
        id: "n1",
        type: "default",
        position: { x: 0, y: 0 },
        data: { type: "code", label: "Code", category: "data", config: {} },
      },
    ] as never,
    edges: [],
    selectedNodeId: "n1",
  });
  useExecutionStore.getState().addNodeResult({
    nodeId: "n1",
    nodeLabel: "Code",
    nodeType: "code",
    nodeCategory: "data",
    status: "failed",
    error: MESSAGE,
    errorCode,
    outputData: null,
  });
  render(<NodeSettingsPanel />);
  fireEvent.click(screen.getByText(locale === "ko" ? "정보" : "Info"));
}

describe("NodeSettingsPanel: 최근 실행 결과의 에러 문구", () => {
  const initialLocale = useLocaleStore.getState().locale;
  beforeEach(() => useExecutionStore.getState().reset());
  afterEach(() => {
    useExecutionStore.getState().reset();
    useEditorStore.setState({ nodes: [], edges: [], selectedNodeId: null });
    useLocaleStore.setState({ locale: initialLocale });
  });

  it("한국어 로케일: 매핑이 있는 코드는 한국어 문구", () => {
    renderInfoTab("ko", "CODE_EXECUTION_FAILED");
    expect(screen.getByText(ERROR_KO.CODE_EXECUTION_FAILED)).toBeDefined();
    expect(screen.queryByText(MESSAGE)).toBeNull();
  });

  it.each([
    ["한국어 로케일: 매핑이 없는 코드", "ko", UNMAPPED_CODE],
    ["한국어 로케일: 코드가 없는 에러", "ko", undefined],
    ["영어 로케일: 매핑이 있는 코드", "en", "CODE_EXECUTION_FAILED"],
  ] as const)("%s 는 영문 메시지", (_name, locale, code) => {
    renderInfoTab(locale, code);
    expect(screen.getByText(MESSAGE)).toBeDefined();
  });
});
