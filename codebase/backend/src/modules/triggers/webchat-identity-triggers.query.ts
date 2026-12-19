import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { isPlainRecord } from '../../common/utils/plain-record';
import { Trigger } from './entities/trigger.entity';
import {
  isWebChatInstance,
  readStoredIdentity,
  readWebChatIdentityMode,
} from './webchat-identity-secret';

/** 고객 식별을 켠 웹채팅 트리거의 회원 ID 출처 */
export interface WebChatIdentityTriggerFacts {
  /** `memberSource.integrationId`. 출처를 정하지 않았으면 `null` */
  memberSourceIntegrationId: string | null;
}

/**
 * 워크플로우의 웹채팅 트리거 가운데 고객 식별 모드가 `off` 가 아닌 것의 회원 ID 출처를 읽는 포트. SOP 에이전트 노드의 그래프
 * 경고가 쓴다(NERV `CLE-NODE-SOP-CONFIG` 「그래프 경고」).
 */
@Injectable()
export class WebChatIdentityTriggersQuery {
  constructor(
    @InjectRepository(Trigger)
    private readonly triggerRepository: Repository<Trigger>,
  ) {}

  /** 워크플로우의 웹채팅 트리거 가운데 고객 식별 모드가 `off` 가 아닌 것의 회원 ID 출처. 워크스페이스로 한정한다. */
  async findByWorkflow(
    workflowId: string,
    workspaceId: string,
  ): Promise<WebChatIdentityTriggerFacts[]> {
    const rows = await this.triggerRepository.find({
      where: { workflowId, workspaceId, type: 'webhook' },
      select: { id: true, type: true, config: true },
    });
    return rows
      .filter(
        (row) =>
          isWebChatInstance(row) &&
          readWebChatIdentityMode(row.config) !== 'off',
      )
      .map((row) => {
        const source = readStoredIdentity(row.config).memberSource;
        const integrationId = isPlainRecord(source)
          ? source.integrationId
          : undefined;
        return {
          memberSourceIntegrationId:
            typeof integrationId === 'string' && integrationId !== ''
              ? integrationId
              : null,
        };
      });
  }
}
