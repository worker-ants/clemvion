"use client";

import { useState } from "react";
import { Loader2, Square } from "lucide-react";
import { toast } from "sonner";
import { useHasRole } from "@/components/auth/role-gate";
import { Button } from "@/components/ui/button";
import { executionsApi } from "@/lib/api/executions";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";

/** 중지 API 의 응답. */
export type StoppedExecution = Awaited<ReturnType<typeof executionsApi.stop>>;

interface StopExecutionButtonProps {
  executionId: string;
  /** 서버가 중지를 받은 뒤 부른다. 화면에 반영하는 방법은 화면마다 다르다. */
  onStopped?: (stopped: StoppedExecution) => void;
  className?: string;
}

/**
 * 실행을 중지하는 버튼(CLE-EXEC-RUN-START 「실행 중지」). 중지할 수 있는 상태일 때만 그리는 것은 부르는
 * 화면의 몫이다. 서버가 editor 이상의 역할을 요구하므로 뷰어에게는 그리지 않는다. 그리면 누를 때마다 403 이다.
 */
export function StopExecutionButton({
  executionId,
  onStopped,
  className,
}: StopExecutionButtonProps) {
  const t = useT();
  const canEdit = useHasRole("editor");
  const [stopping, setStopping] = useState(false);

  if (!canEdit) return null;

  const handleClick = async () => {
    setStopping(true);
    try {
      const stopped = await executionsApi.stop(executionId);
      onStopped?.(stopped);
      toast.success(t("executions.stopped"));
    } catch (err) {
      console.error("Stop failed:", err);
      toast.error(t("executions.stopFailed"));
    } finally {
      setStopping(false);
    }
  };

  return (
    <Button
      size="sm"
      variant="destructive"
      className={cn("gap-1.5", className)}
      disabled={stopping}
      onClick={() => void handleClick()}
      title={t("executions.stop")}
    >
      {stopping ? (
        <Loader2 size={14} className="animate-spin" />
      ) : (
        <Square size={14} />
      )}
      {t("executions.stop")}
    </Button>
  );
}
