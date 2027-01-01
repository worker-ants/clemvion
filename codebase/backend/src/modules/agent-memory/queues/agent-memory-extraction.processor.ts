import {
  InjectQueue,
  OnWorkerEvent,
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';
import { Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { Job } from 'bullmq';
import { errorMessage } from '../../../common/utils/error-message';
import { sanitizeLastErrorMessage } from '../../../shared/utils/sanitize-error-message';
import {
  incompleteReplyError,
  isIncompleteReply,
} from '../../llm/incomplete-reply';
import { LlmService } from '../../llm/llm.service';
import { AgentMemoryService } from '../agent-memory.service';
import {
  AGENT_MEMORY_EXTRACTION_QUEUE,
  AgentMemoryExtractionJob,
  EXTRACTION_SYSTEM_PROMPT,
  buildExtractionTranscript,
  parseExtractionResponse,
} from './agent-memory-extraction.queue';

/**
 * 턴 경계 비동기 추출 worker (spec/5-system/17-agent-memory.md §3, AGM-04).
 *
 * 핸들러(hot path) 가 enqueue 한 turn 스냅샷을 소비해:
 *  1. transcript 렌더 → 추출 LLM 콜 (LlmService.chat, 노드 llmConfigId/model 재사용)
 *  2. JSON 배열 파싱 (실패 graceful — 빈 배열). 끝까지 나오지 않은 답은 파싱하지 않고 던진다
 *  3. `AgentMemoryService.saveMemories` 로 content 단위 사실 저장
 *
 * turns 가 비었거나 transcript 가 비었거나 추출 결과가 없으면 no-op. 추출
 * 실패는 throw 한다. 재시도 횟수와 간격은 작업을 넣는 `AgentMemoryService.scheduleExtraction` 이 정한다. hot path 와 완전히 분리된
 * 경로이므로 여기서의 실패/지연은 응답 latency 에 영향을 주지 않는다.
 */
@Processor(AGENT_MEMORY_EXTRACTION_QUEUE, { concurrency: 2 })
export class AgentMemoryExtractionProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(AgentMemoryExtractionProcessor.name);

  constructor(
    private readonly llmService: LlmService,
    private readonly agentMemoryService: AgentMemoryService,
    @InjectQueue(AGENT_MEMORY_EXTRACTION_QUEUE)
    private readonly queue: Queue<AgentMemoryExtractionJob>,
  ) {
    super();
  }

  /** Redis 응답을 기다리느라 부팅이 늦어지지 않게 결과를 기다리지 않는다. */
  onApplicationBootstrap(): void {
    void this.removeFailedJobs();
  }

  /**
   * 이 큐의 작업 id 는 범위마다 하나다. 실패한 작업이 남아 있으면 같은 범위의 새 작업이 등록되지 않으므로
   * 워커가 뜰 때 모두 지운다. 지금 넣는 작업은 `removeOnFail` 로 스스로 지워지므로 그 옵션 없이 들어간 예전
   * 작업이 대상이다. 여러 워커가 함께 떠도 남은 것만 지운다.
   */
  private async removeFailedJobs(): Promise<void> {
    try {
      const removed = await this.queue.clean(0, 0, 'failed');
      this.logger.log(`실패한 메모리 추출 작업 ${removed.length}건을 지웠다`);
    } catch (err) {
      const reason = errorMessage(err);
      this.logger.warn(
        `실패한 메모리 추출 작업을 지우지 못했다: ${sanitizeLastErrorMessage(reason)}`,
      );
    }
  }

  /**
   * 더 시도하지 않는 작업만 남긴다. 그 구간의 추출은 포기한다. 대화 본문은 적지 않는다.
   *
   * 멈춘 작업으로 판정되면 시도 횟수가 남아도 포기하므로 횟수를 세지 않고 `finishedOn` 을 본다.
   */
  @OnWorkerEvent('failed')
  onFailed(job: Job<AgentMemoryExtractionJob> | undefined, err: Error): void {
    const reason = sanitizeLastErrorMessage(errorMessage(err));
    if (!job) {
      this.logger.warn(`메모리 추출 실패 (작업 정보 없음): ${reason}`);
      return;
    }
    if (!job.finishedOn) return;
    this.logger.warn(
      `메모리 추출을 포기한다 — workspace=${job.data?.workspaceId} scope=${job.data?.scopeKey} ` +
        `attempt=${job.attemptsMade}/${job.opts?.attempts ?? 1}: ${reason}`,
    );
  }

  async process(job: Job<AgentMemoryExtractionJob>): Promise<void> {
    const {
      workspaceId,
      scopeKey,
      llmConfigId,
      model,
      extractionModelConfigId,
      embeddingModelConfigId,
      turns,
      ttlDays,
    } = job.data ?? {};
    if (!workspaceId || !scopeKey) return;
    if (!Array.isArray(turns) || turns.length === 0) return;

    const transcript = buildExtractionTranscript(turns);
    if (!transcript.trim()) return;

    // 추출 LLM config: 전용 config(extractionModelConfigId) 우선 — 그 config 의
    // provider/credential/defaultModel 사용(노드 main 과 분리, §12.12 재번복). 미설정이면
    // 노드 llmConfigId(없으면 워크스페이스 기본) chat config 로 폴백.
    // NOTE: `||` 는 의도적이다 — config-selector 의 빈 선택은 빈 문자열("")="노드 config 상속"
    // 의미이므로 ""(falsy)도 llmConfigId 로 폴백해야 한다. `??` 로 바꾸면 ""을 실제 config id
    // 로 간주해 resolveConfig("") 를 시도하므로 금지.
    const llmConfig = await this.llmService.resolveConfig(
      extractionModelConfigId || llmConfigId || undefined,
      workspaceId,
    );

    // 추출 모델: 전용 config 지정 시 그 config 의 defaultModel, 아니면 노드 model →
    // defaultModel 폴백(§3·§6.1 단계 2.7·§12.12 — 전용 미설정이면 기존 동작 유지).
    const resolvedExtractionModel = extractionModelConfigId
      ? llmConfig.defaultModel
      : model || llmConfig.defaultModel;

    const result = await this.llmService.chat(llmConfig, {
      model: resolvedExtractionModel,
      messages: [
        { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
        { role: 'user', content: transcript },
      ],
      // 결정적·간결 추출 — 낮은 temperature.
      temperature: 0,
      responseFormat: 'json',
    });

    if (isIncompleteReply(result.finishReason)) {
      throw incompleteReplyError(result.finishReason);
    }

    const facts = parseExtractionResponse(result.content);
    if (facts.length === 0) return;

    // W4: payload ttlDays 런타임 검증 — 양의 유한수만 통과, 그 외(0/음수/NaN/
    // 비숫자)는 undefined 로 정규화해 무만료로 본다 (오염된 payload 방어).
    const safeTtlDays =
      typeof ttlDays === 'number' && Number.isFinite(ttlDays) && ttlDays > 0
        ? ttlDays
        : undefined;

    await this.agentMemoryService.saveMemories({
      workspaceId,
      scopeKey,
      items: facts.map((item) => ({
        content: item.content,
        // LLM 이 분류한 kind 를 metadata 에 저장 (AGM-11 — 기존 hardcoded 'fact' 대체).
        metadata: { kind: item.kind, source: 'turn_boundary_extraction' },
      })),
      // 저장 임베딩 출처 — 회수와 동일 embedding ModelConfig(차원·endpoint 일치, §3).
      // 미설정이면 saveMemories 가 워크스페이스 기본 embedding config 로 폴백한다.
      embedCfgSource: {
        embeddingModelConfigId: embeddingModelConfigId ?? undefined,
      },
      // TTL (일) — 노드 config memoryTtlDays 전달분 (AGM-10). 미설정이면 무만료.
      ttlDays: safeTtlDays,
    });

    this.logger.debug(
      `Extracted ${facts.length} memory item(s) for scope ${scopeKey}`,
    );
  }
}
