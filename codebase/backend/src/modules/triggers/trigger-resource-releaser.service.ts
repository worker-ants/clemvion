import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { ChannelListenerRegistry } from '../chat-channel/channel-listener.registry';
import { ChatChannelConfig } from '../chat-channel/types';
import { Schedule } from '../schedules/entities/schedule.entity';
import { ScheduleRunnerService } from '../schedules/schedule-runner.service';
import { SecretResolverService } from '../secret-store/secret-resolver.service';
import { Workflow } from '../workflows/entities/workflow.entity';
import { Workspace } from '../workspaces/entities/workspace.entity';
import { ChatChannelBinderService } from './chat-channel-binder.service';
import { resolveAndCloseTriggerTokenStreams } from '../external-interaction/interaction-stream-closer';
import { Trigger } from './entities/trigger.entity';
import type { DeleteLockBoundedManager } from './trigger-config-lock';
import {
  cleanUpDeletedTriggersAfterCommit,
  LockedParentTriggers,
  TriggerParent,
  TriggerResourceReleasePort,
  undoAbsentTriggerWrite,
} from './trigger-resource-release';

/**
 * 트리거 행을 없애는 **네 경로**(트리거 · 스케줄 · 워크플로 · 워크스페이스 삭제)와, 삭제와 겹친
 * 쓰기 경로가 쓰는 자원 정리 협력자.
 *
 * 순서·실패 정책은 `trigger-resource-release.ts` 가 SoT 다 — 여기는 그 정책에 **의존성을 배선**한다.
 * 스케줄 삭제만 이 서비스를 쓰지 않는다: `TriggersModule` 이 `SchedulesModule` 을 import 하므로
 * 반대 방향은 순환이다. 그쪽은 순수 함수를 직접 부른다(스케줄 트리거는 chat channel 을 못 가져
 * 외부 해제가 schedule job 하나뿐이다).
 */
@Injectable()
export class TriggerResourceReleaserService implements TriggerResourceReleasePort {
  private readonly logger = new Logger(TriggerResourceReleaserService.name);

  constructor(
    @InjectRepository(Trigger)
    private readonly triggerRepository: Repository<Trigger>,
    @InjectRepository(Schedule)
    private readonly scheduleRepository: Repository<Schedule>,
    private readonly scheduleRunner: ScheduleRunnerService,
    private readonly chatChannelBinder: ChatChannelBinderService,
    private readonly channelListenerRegistry: ChannelListenerRegistry,
    private readonly secrets: SecretResolverService,
    // SSE 스트림 닫기 포트를 지연 해석한다 — `interaction-stream-closer.ts` 참조.
    private readonly moduleRef: ModuleRef,
  ) {}

  /**
   * 트리거 하나의 외부 자원을 해제한다 — 행 삭제 **전**, 트랜잭션 **밖**.
   *
   * schedule job 해제가 실패하면 **던진다** — 삭제를 멈춘다(종전 `TriggersService.remove()` 와
   * 같다). provider teardown 은 best-effort 라 binder 가 삼킨다.
   */
  async releaseExternal(trigger: Trigger): Promise<void> {
    await this.releaseExternalMany([trigger]);
  }

  /**
   * 부모 밑 트리거들의 외부 자원을 해제한다 — 트랜잭션 **전**의 스냅샷 기준이다.
   *
   * **남는 창**: 이 스냅샷 뒤·부모 잠금 전에 생긴 트리거는 외부 해제를 받지 못한다(비밀은
   * {@link lockParentAndListTriggerIds} 가 잠금 뒤 열거로 덮는다). spec 트리거 목록 §4.3 이 적어 둔
   * 잔여다 — 닫으려면 외부 해제를 커밋 뒤로 옮겨야 하는데 그러면 schedule 행이 CASCADE 로 사라져
   * job id 를 못 찾는다.
   *
   * **외부 해제가 읽는 컬럼만 적재한다** — `id`(schedule 조회 · listener unregister · 로그) ·
   * `type`(schedule 판별) · `config`(chat channel teardown 이 `config.chatChannel` 을 읽는다). 워크스페이스
   * 삭제는 트리거 전부를 한 번에 올리므로 나머지 컬럼(비밀 ref · 헬스 · 타임스탬프)은 싣지 않는다.
   * **`config` 를 빼면 teardown 이 설정을 못 찾아 조용히 no-op 이 된다** — 필드를 더 줄일 때 소비처부터 볼 것.
   */
  async releaseExternalForParent(parent: TriggerParent): Promise<void> {
    const triggers = await this.triggerRepository.find({
      select: { id: true, type: true, config: true },
      where: parent,
    });
    await this.releaseExternalMany(triggers);
  }

  async lockParentAndListTriggerIds(
    manager: DeleteLockBoundedManager,
    parent: TriggerParent,
  ): Promise<LockedParentTriggers> {
    // 잠그며 읽은 행을 **돌려준다** — 종전엔 버렸다. 동시 삭제 두 요청이 잠금 없는 선조회를 모두
    // 통과한 뒤, 먼저 커밋한 쪽이 행을 지우면 두 번째는 «잠글 행이 없다» 를 알지 못한 채 진행해
    // 감사 행을 한 번 더 남겼다(`manager.remove` 는 0행이어도 던지지 않는다).
    const parentRow =
      'workflowId' in parent
        ? await manager.findOne(Workflow, {
            select: { id: true },
            where: { id: parent.workflowId },
            lock: { mode: 'pessimistic_write' },
          })
        : await manager.findOne(Workspace, {
            select: { id: true },
            where: { id: parent.workspaceId },
            lock: { mode: 'pessimistic_write' },
          });
    const rows = await manager.find(Trigger, {
      select: { id: true },
      where: parent,
    });
    return {
      parentPresence: parentRow ? 'present' : 'absent',
      triggerIds: rows.map((row) => row.id),
    };
  }

  async releaseSecretsAfterCommit(
    triggerIds: readonly string[],
    caller: string,
  ): Promise<void> {
    // 비밀 삭제 뒤 그 트리거들의 트리거 단위 토큰으로 연 SSE 스트림을 닫는다. 닫을 트리거는 비밀 삭제가 쓰는
    // 열거를 그대로 쓰고 새 조회를 더하지 않는다. 스케줄 삭제도 같은 함수를 부른다.
    await cleanUpDeletedTriggersAfterCommit(
      { secrets: this.secrets, moduleRef: this.moduleRef, logger: this.logger },
      triggerIds,
      caller,
    );
  }

  /**
   * 트리거 단위 토큰이 무효가 된 트리거들의 SSE 스트림을 닫는다(best-effort, 던지지 않는다). 재발급(`revoke-token`)과
   * PATCH 가 전략을 바꿔 토큰을 지울 때 `TriggersService` 가 커밋 **뒤에** 부른다. 삭제 경로는 이 메서드가 아니라
   * {@link releaseSecretsAfterCommit} 이 닫는다.
   *
   * 포트를 지연 해석하는 `ModuleRef` 를 이 서비스 한 곳에만 둔다 — `TriggersService` 가 직접 쥐지 않게 한다.
   */
  closeTriggerTokenStreams(
    triggerIds: readonly string[],
    caller: string,
  ): void {
    resolveAndCloseTriggerTokenStreams(
      this.moduleRef,
      triggerIds,
      this.logger,
      caller,
    );
  }

  /**
   * 락 안 재기록이 행 부재로 쓰지 못한 쓰기를 되돌린다 — `undoAbsentTriggerWrite` 참조.
   *
   * @param chatChannel 이 요청이 provider 에 등록한 설정. 등록이 없었으면 `undefined`.
   */
  async undoAbsentWrite(
    triggerId: string,
    chatChannel: ChatChannelConfig | undefined,
    caller: string,
  ): Promise<void> {
    await undoAbsentTriggerWrite(
      {
        teardown: chatChannel
          ? () =>
              this.chatChannelBinder.teardownRegisteredChannel(
                triggerId,
                chatChannel,
              )
          : undefined,
        secrets: this.secrets,
        logger: this.logger,
      },
      triggerId,
      caller,
    );
  }

  /**
   * schedule job 은 스케줄 행을 **한 번에** 조회한다 — 워크스페이스 삭제가 트리거 수만큼 조회하지
   * 않게. provider teardown 은 순서대로 부른다: 삭제는 드문 관리 동작이고, 동시에 부르면 같은
   * provider 에 한꺼번에 요청이 몰린다.
   */
  private async releaseExternalMany(triggers: Trigger[]): Promise<void> {
    const scheduleTriggerIds = triggers
      .filter((trigger) => trigger.type === 'schedule')
      .map((trigger) => trigger.id);
    if (scheduleTriggerIds.length > 0) {
      const schedules = await this.scheduleRepository.find({
        where: { triggerId: In(scheduleTriggerIds) },
      });
      await this.removeScheduleJobsOrRestore(schedules);
    }
    // [채팅 채널 「R8 트리거 단위 listener 정책」](CLE-CHAT-CORE#r8-트리거-단위-listener-정책) 해제 뒤 도착한 race event 가 dispatcher 에
    // 닿아도 안전하게. 다른 인스턴스의 레지스트리에서도 빠진다. `unregister` 는 자기 `Map` 에서 바로
    // 빼고 Redis PUBLISH 왕복만 기다리므로 트리거마다 기다리지 않고 모아 두었다가 루프 뒤에 한 번에
    // 기다린다. Redis 가 느리면 대기가 트리거 수만큼 쌓이지 않고 한 번의 상한(bus 의 응답 대기 상한)으로
    // 묶인다. 채팅 채널이 있었던 트리거만 부른다. 스케줄 · 일반 웹훅은 레지스트리에 든 적이 없다.
    const unregistering: Array<Promise<void>> = [];
    try {
      for (const trigger of triggers) {
        await this.chatChannelBinder.teardownChatChannel(trigger);
        if (this.hadChatChannel(trigger)) {
          unregistering.push(this.unregisterListenerQuietly(trigger.id));
        }
      }
    } finally {
      // teardown 이 던져 루프가 끊겨도 이미 시작한 알림은 끝까지 기다린다. 원래 오류를 가리지 않도록
      // settled 로 모은다.
      await Promise.allSettled(unregistering);
    }
  }

  /**
   * listener 레지스트리에서 트리거를 빼고, 거부되면 warn 만 남긴다. `unregister` 는 던지지 않는다.
   * 그래도 거부되면 다음 트리거의 teardown 을 기다리는 동안 처리되지 않은 거부가 되므로 부른 자리에서
   * 받는다. 돌려주는 Promise 는 거부되지 않는다.
   */
  private unregisterListenerQuietly(triggerId: string): Promise<void> {
    return this.channelListenerRegistry
      .unregister(triggerId)
      .catch((err: unknown) => {
        this.logger.warn(
          `listener unregister 실패 (trigger=${triggerId}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
  }

  /**
   * 이 트리거가 채팅 채널 listener 레지스트리에 들었을 수 있는가. `config.chatChannel` 이 있거나
   * 이 프로세스의 레지스트리에 항목이 있으면 참이다. 둘을 OR 로 거는 이유는 설정만 지운 PATCH 뒤에도
   * 항목이 남을 수 있어서다(`config` 로만 판별하면 그 항목이 다른 인스턴스에 남는다).
   */
  private hadChatChannel(trigger: Trigger): boolean {
    const chatChannel = (
      trigger.config as { chatChannel?: unknown } | null | undefined
    )?.chatChannel;
    if (typeof chatChannel === 'object' && chatChannel !== null) return true;
    return this.channelListenerRegistry.has(trigger.id);
  }

  /**
   * schedule job 을 **전부 시도**하고, 하나라도 실패하면 이미 해제한 활성 job 을 **다시 등록한 뒤**
   * 던진다 — 삭제는 멈춘다.
   *
   * 앞에서부터 해제하다 k 번째에서 그냥 던지면 1..k-1 은 Redis 에서 사라졌는데 행은 남는다: 스케줄은
   * 활성인데 발화하지 않는 상태가 재시작(`onModuleInit` 재등록) 전까지 조용히 굳는다. 이 PR 이 없애려는
   * 결함 클래스라 되돌린다. 복구도 실패하면 소리내어 남긴다 — 재시작이 마지막 그물이다.
   */
  private async removeScheduleJobsOrRestore(
    schedules: Schedule[],
  ): Promise<void> {
    const removed: Schedule[] = [];
    const failures: Array<{ scheduleId: string; reason: string }> = [];
    for (const schedule of schedules) {
      try {
        await this.scheduleRunner.removeJob(schedule.id);
        removed.push(schedule);
      } catch (err) {
        failures.push({
          scheduleId: schedule.id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (failures.length === 0) return;

    for (const schedule of removed.filter((s) => s.isActive)) {
      try {
        await this.scheduleRunner.registerJob(schedule);
      } catch (err) {
        this.logger.error(
          `schedule=${schedule.id} 의 job 을 삭제 중단 뒤 다시 등록하지 못했다 — 재시작 전까지 발화하지 ` +
            `않는다(부팅 시 활성 스케줄을 재등록한다): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    throw new Error(
      `schedule job 해제 실패 — 삭제를 멈췄다(${failures
        .map((f) => `schedule=${f.scheduleId}: ${f.reason}`)
        .join('; ')})`,
    );
  }
}
