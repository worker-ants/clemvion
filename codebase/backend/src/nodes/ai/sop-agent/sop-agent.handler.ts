import type {
  ExecutionContext,
  NodeHandler,
  NodeHandlerOutput,
  ValidationResult,
} from '../../core/node-handler.interface';
import { evaluateMetadataBlockingErrors } from '../../core/metadata-validation';
import { sopAgentNodeMetadata } from './sop-agent.schema';

/**
 * SOP 에이전트 노드 핸들러. 지금은 노드 등록에 필요한 실행 전 검증만 한다(CLE-NODE-SOP-CONFIG 「검증」).
 *
 * 멀티턴 실행 · 재개 · 확인 카드는 노드 핸들러 작업이 이 클래스를 `ResumableNodeHandler` 로 넓혀 채운다
 * (CLE-NODE-SOP-EXEC). 그 전까지 실행은 분명한 에러로 끝낸다. 조용히 다음 노드로 넘어가면 고객 응대가 빈 응답으로 끝난다.
 */
export class SopAgentHandler implements NodeHandler {
  metadata = sopAgentNodeMetadata;

  validate(config: Record<string, unknown>): ValidationResult {
    // 노드 경고(`sop_agent:no-procedure-book`)와 설정 모양(`validateConfig`)을 함께 본다.
    const errors = evaluateMetadataBlockingErrors(this.metadata, config);
    return { valid: errors.length === 0, errors };
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- 실행을 채우기 전까지 NodeHandler 의 async 계약만 지킨다
  async execute(
    _input: unknown,
    _config: Record<string, unknown>,
    _context: ExecutionContext,
  ): Promise<NodeHandlerOutput> {
    throw new Error('SOP Agent node cannot run yet.');
  }
}
