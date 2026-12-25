import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { downloadBlob } from "@/components/procedure-book/download-blob";
import {
  procedureBooksApi,
  procedureBooksListQueryKey,
  PROCEDURE_BOOK_OPTIONS_PARAMS,
} from "@/lib/api/procedure-books";
import { statisticsApi, type SopMetricsReport } from "@/lib/api/statistics";
import { useT } from "@/lib/i18n";

/** SOP 통계가 받는 사용자 지정 범위의 상한. 백엔드 `SopStatisticsService` 도 같은 값으로 거른다. */
const SOP_MAX_RANGE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

interface SopStatisticsParams {
  /** SOP 탭을 보고 있는지. 아니면 아무것도 조회하지 않는다. */
  active: boolean;
  period: string;
  /** 적용한 사용자 지정 범위. 프리셋이면 비어 있다. */
  range: { startDate?: string; endDate?: string };
  /** 사용자 지정 기간을 골랐지만 범위를 아직 적용하지 않았으면 false */
  rangeReady: boolean;
}

/** 통계 화면 SOP 탭의 절차집 필터 · 리포트 조회 · 내보내기. 기간 필터는 실행 탭과 함께 쓰므로 페이지가 넘겨 준다. */
export function useSopStatistics({
  active,
  period,
  range,
  rangeReady,
}: SopStatisticsParams) {
  const t = useT();
  const [bookId, setBookId] = useState("");

  const rangeTooLong =
    !!range.startDate &&
    !!range.endDate &&
    Date.parse(range.endDate) - Date.parse(range.startDate) >
      SOP_MAX_RANGE_DAYS * DAY_MS;

  const { data: books } = useQuery({
    queryKey: procedureBooksListQueryKey(PROCEDURE_BOOK_OPTIONS_PARAMS),
    queryFn: () => procedureBooksApi.list(PROCEDURE_BOOK_OPTIONS_PARAMS),
    staleTime: 60_000,
    enabled: active,
  });

  const {
    data: report,
    isLoading,
    isError,
  } = useQuery<SopMetricsReport>({
    queryKey: ["statistics-sop", period, bookId, range],
    queryFn: () =>
      statisticsApi.getSopMetrics({
        period,
        ...(bookId ? { procedureBookId: bookId } : {}),
        ...range,
      }),
    enabled: active && rangeReady && !rangeTooLong,
  });

  const bookName = bookId
    ? (books?.items.find((book) => book.id === bookId)?.name ??
      t("statistics.unknownProcedureBook"))
    : t("statistics.allProcedureBooks");

  // 화면이 받은 리포트를 그대로 저장한다. 실행 통계의 내보내기 API 는 부르지 않는다.
  const exportReport = useCallback(() => {
    if (!report) return;
    downloadBlob(
      new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }),
      `sop-metrics-${period}.json`,
    );
  }, [report, period]);

  return {
    books: books?.items,
    bookName,
    setBookId,
    report,
    isLoading,
    isError,
    rangeTooLong,
    exportReport,
  };
}

export type SopStatistics = ReturnType<typeof useSopStatistics>;
