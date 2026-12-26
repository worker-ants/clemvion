import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type Redis from 'ioredis';
import { RedisConnectionProvider } from '../../common/redis/redis-connection.provider';
import { randomBytes, createHash, timingSafeEqual } from 'crypto';
import {
  JsonWebTokenError,
  TokenExpiredError,
  sign,
  verify,
} from 'jsonwebtoken';
import { ExecutionToken } from './entities/execution-token.entity';
import { ExecutionStatus } from '../executions/entities/execution.entity';
import { WEBCHAT_IDLE_REAP_BATCH_LIMIT } from './webchat-idle-reaper.types';
import { processInBatches } from '../../common/utils/process-in-batches';
import { BusinessMetricsService } from '../metrics/business-metrics.service';
import { ITK_PREFIX, newPerTriggerToken } from './per-trigger-token';
import { sopApprovalHoldSql } from '../sop/approval/sop-approval-request.conditions';

/**
 * [Spec EIA §3.3 / §R4] — 인터랙션 토큰 두 family.
 *
 * - `iext_*` (per_execution): HS256 JWT, payload `{ sub: executionId, aud: 'interaction', exp, jti }`.
 *   기본 수명 1h. execution 종료 시 jti 가 Redis blacklist 에 등록되어 즉시 invalidate.
 * - `itk_*` (per_trigger): 32 bytes random hex opaque token. Trigger.config.interaction.triggerToken
 *   에 보관. Trigger 삭제 또는 명시 revoke 시까지 유효.
 *
 * Redis 가 down 인 경우 `blacklist` 검사 자체가 fail-open (graceful degrade) — 단명 토큰의 위험은
 * 제한적이지만, 보안 핵심 경로이므로 로그로 명시 경고를 남긴다. 본 정책은 [Spec EIA §8.3] 의
 * "execution 종료 시 즉시 blacklist 등록" 의무가 만족되지 않는 환경에서도 시스템이 멈추지 않도록 함.
 * blacklist 명령이 실패해 넘어간 건은 `clemvion.redis.fail_open{component=token_blacklist}` 로 센다
 * (GET 실패 `get_failed`, SET 실패 `set_failed`). Redis 미설정 · `execution_token` 테이블 오류는 세지 않는다.
 */

export const IEXT_PREFIX = 'iext_';
export const INTERACTION_TOKEN_AUDIENCE = 'interaction';

/** iext 토큰의 default 수명 (초). [Spec EIA §3.3 EIA-AU-02]. */
const IEXT_DEFAULT_TTL_SEC = 60 * 60; // 1h
/** refresh 가능한 만료 임박 윈도우 (초). [Spec EIA §3.3 EIA-AU-05]. */
const IEXT_REFRESH_WINDOW_SEC = 30 * 60; // 30min
const BLACKLIST_KEY_PREFIX = 'iext:blacklist:';

/**
 * dev/test 전용 fallback 서명 키 — env(`INTERACTION_JWT_SECRET`/`JWT_SECRET`) 미설정 시에만 쓰인다.
 * 모듈 로드 시 1회 생성하는 **ephemeral random** 이라 버전 이력에 예측 가능한 고정 secret 을 남기지
 * 않는다(예: 옛 하드코딩 `'interaction-fallback'` 제거). 같은 프로세스 안에서는 일관돼 mint↔verify
 * 라운드트립이 가능하나, 재시작마다 값이 바뀌어 dev 토큰은 재시작 후 무효가 된다. **prod 는 env
 * secret 필수(아래 fail-closed) — 본 키는 절대 쓰이지 않는다.** 설정한 `INTERACTION_JWT_SECRET` 의 예시 값 ·
 * 공백뿐인 값 · 짧은 값은 `assertProductionConfig`(`common/config/production-guards.ts`)가 부팅 때 막는다.
 */
const DEV_EPHEMERAL_SECRET = randomBytes(32).toString('hex');

/** terminal revoke reconciliation sweep 의 단일 배치 기본 상한 ([Spec EIA §9.3 R15]). */
const RECONCILE_BATCH_LIMIT = 500;
/** batchLimit 인자 clamp 상한 — 과대 입력으로 인한 DB/Redis 과부하 방어. */
const RECONCILE_BATCH_MAX = 1000;
/** sweep 의 execution 단위 병렬 처리 동시성 (N+1 직렬 왕복 완화). */
const RECONCILE_CONCURRENCY = 20;
/**
 * reconciliation sweep 의 terminal execution 상태 — 잔존 토큰 회수 대상. enum 확장 시 동기화.
 * (SQL `IN` 절용 배열. `interaction.service.ts` 의 동명 `ReadonlySet`(`.has()` 용)과 용도·타입이
 * 달라 파일별 private 로 분리 — 이름 충돌 회피 위해 `RECONCILE_` prefix.)
 */
const RECONCILE_TERMINAL_STATUSES: readonly ExecutionStatus[] = [
  ExecutionStatus.COMPLETED,
  ExecutionStatus.FAILED,
  ExecutionStatus.CANCELLED,
];

export interface IssuePerExecutionResult {
  /** `iext_<jwt>` 형식의 전체 토큰. */
  token: string;
  /** JWT exp 의 ISO 8601 timestamp. */
  expiresAt: string;
  /** JWT jti — revoke / blacklist 키. */
  jti: string;
}

export interface VerifyResult {
  valid: boolean;
  /** valid=true 일 때만 노출. */
  executionId?: string;
  jti?: string;
  /** valid=false 일 때만. */
  reason?:
    | 'malformed'
    | 'expired'
    | 'blacklisted'
    | 'audience_mismatch'
    | 'scope_mismatch';
}

@Injectable()
export class InteractionTokenService {
  private readonly logger = new Logger(InteractionTokenService.name);
  private readonly redis: Redis | null;
  /** HS256 시크릿. `INTERACTION_JWT_SECRET` env (없으면 access-token secret 으로 fallback). */
  private readonly secret: string;

  constructor(
    @Optional() configService?: ConfigService,
    @Optional() @Inject('INTERACTION_TOKEN_REDIS') injectedRedis?: Redis,
    /**
     * [Spec EIA §3.3 EIA-AU-04] — 발급된 iext jti 의 영속 추적. 미주입 (테스트 / 옛 모듈 설정) 시
     * tracking 비활성으로 fallback — Redis blacklist 만 기능, terminal 시 즉시 revoke 불가능
     * (exp 자연 무효화로만 보호).
     */
    @Optional()
    @InjectRepository(ExecutionToken)
    private readonly executionTokenRepository?: Repository<ExecutionToken>,
    @Optional() redisConn?: RedisConnectionProvider,
    @Optional() private readonly metrics?: BusinessMetricsService,
  ) {
    // Redis: 테스트 주입(injectedRedis) 우선, 아니면 공유 command connection (INFO-12).
    // 미가용(config 누락/장애) 시 null 로 degrade — blacklist 검사 fail-open (위 클래스 주석).
    this.redis = injectedRedis ?? redisConn?.getClientOrNull() ?? null;

    // refactor M-6: raw `process.env.{INTERACTION_JWT_SECRET,JWT_SECRET}` 직접 접근을 제거.
    // interaction namespace(`interaction.jwtSecret`=INTERACTION_JWT_SECRET, 미설정 시 undefined)
    // → jwt namespace(`jwt.secret`=JWT_SECRET) 순 `??` fallback 으로 기존 resolution 순서를 보존.
    const envSecret =
      configService?.get<string>('interaction.jwtSecret') ??
      configService?.get<string>('jwt.secret') ??
      null;
    if (!envSecret) {
      // Fail-closed (OAUTH_STUB_MODE / LLM_STUB_MODE 부팅 가드 패턴): 프로덕션에서
      // interaction 토큰 secret 이 없으면 비보안 fallback 으로 서명하지 않고 즉시
      // throw 해 부팅을 막는다. (실무상 JWT_SECRET 가 앱 인증에 필수라 도달 드물지만,
      // 계약을 명시해 fallback 서명 가능성을 원천 차단.) dev/test 는 placeholder 유지.
      // 운영 부팅의 정식 검사는 `main.ts` 의 `assertProductionConfig` 다(CLE-EIA REQ-EIA-018,
      // CLE-T-0VV3VR). 이 throw 는 `main.ts` 를 거치지 않는 경로를 위한 이중 방어로 남긴다.
      if (process.env.NODE_ENV === 'production') {
        throw new Error(
          'InteractionTokenService: INTERACTION_JWT_SECRET (또는 JWT_SECRET) 미설정 — ' +
            'NODE_ENV=production 에서는 필수입니다 (fail-closed; 비보안 fallback 서명 불가).',
        );
      }
      this.logger.warn(
        'InteractionTokenService: JWT secret 미설정 — dev 전용 ephemeral random fallback 사용 ' +
          '(재시작마다 변경, dev 토큰 무효화). 프로덕션에서는 반드시 INTERACTION_JWT_SECRET ' +
          '(또는 JWT_SECRET) 환경변수를 설정해야 함.',
      );
    }
    this.secret = envSecret ?? DEV_EPHEMERAL_SECRET;
  }

  // 공유 connection 은 RedisConnectionProvider 가 소유·종료 (INFO-12) — 본 서비스는 quit 안 함.

  // ===========================================================
  // per_execution (iext_*)
  // ===========================================================

  /**
   * 신규 per-execution JWT 발급. terminal 이벤트 발생 전까지 `verifyPerExecution` 에서 valid.
   */
  async issuePerExecution(
    executionId: string,
    opts?: { ttlSec?: number },
  ): Promise<IssuePerExecutionResult> {
    if (!executionId) throw new Error('executionId is required');
    const ttl = opts?.ttlSec ?? IEXT_DEFAULT_TTL_SEC;
    const jti = randomBytes(16).toString('hex');
    const expSec = Math.floor(Date.now() / 1000) + ttl;
    const jwt = sign(
      { sub: executionId, aud: INTERACTION_TOKEN_AUDIENCE, jti },
      this.secret,
      {
        algorithm: 'HS256',
        expiresIn: ttl,
      },
    );
    const result: IssuePerExecutionResult = {
      token: `${IEXT_PREFIX}${jwt}`,
      expiresAt: new Date(expSec * 1000).toISOString(),
      jti,
    };
    // [Spec EIA §3.3 EIA-AU-04] jti 영속 추적 — Repository 미주입 시 fail-open (옛 모듈 설정 호환).
    if (this.executionTokenRepository) {
      try {
        await this.executionTokenRepository.insert({
          jti,
          executionId,
          expAt: new Date(expSec * 1000),
        });
      } catch (err) {
        this.logger.warn(
          `InteractionTokenService: execution_token INSERT 실패 — fail-open: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return result;
  }

  /**
   * iext 토큰 검증. expected executionId 가 명시되면 sub 매칭 검증; 미명시면 sub 만 추출.
   * blacklist 검사는 Redis 가 있을 때만 수행 (없으면 fail-open + warn 로그).
   */
  async verifyPerExecution(
    token: string,
    expectedExecutionId?: string,
  ): Promise<VerifyResult> {
    if (typeof token !== 'string' || !token.startsWith(IEXT_PREFIX)) {
      return { valid: false, reason: 'malformed' };
    }
    const jwtPart = token.slice(IEXT_PREFIX.length);
    let payload: { sub?: unknown; aud?: unknown; jti?: unknown };
    try {
      payload = verify(jwtPart, this.secret, {
        algorithms: ['HS256'],
        audience: INTERACTION_TOKEN_AUDIENCE,
      });
    } catch (err) {
      if (err instanceof TokenExpiredError) {
        return { valid: false, reason: 'expired' };
      }
      if (err instanceof JsonWebTokenError) {
        // audience mismatch / signature 등.
        const msg = err.message.toLowerCase();
        if (msg.includes('audience')) {
          return { valid: false, reason: 'audience_mismatch' };
        }
        return { valid: false, reason: 'malformed' };
      }
      return { valid: false, reason: 'malformed' };
    }
    const sub = typeof payload.sub === 'string' ? payload.sub : null;
    const jti = typeof payload.jti === 'string' ? payload.jti : null;
    if (!sub || !jti) return { valid: false, reason: 'malformed' };
    if (expectedExecutionId && sub !== expectedExecutionId) {
      return { valid: false, reason: 'scope_mismatch' };
    }
    if (this.redis) {
      try {
        const blacklisted = await this.redis.get(
          `${BLACKLIST_KEY_PREFIX}${jti}`,
        );
        if (blacklisted) {
          return { valid: false, reason: 'blacklisted' };
        }
      } catch (err) {
        this.logger.warn(
          `InteractionTokenService: blacklist GET 실패 — fail-open: ${err instanceof Error ? err.message : String(err)}`,
        );
        this.metrics?.recordRedisFailOpen('token_blacklist', 'get_failed');
      }
    }
    return { valid: true, executionId: sub, jti };
  }

  /**
   * jti 를 blacklist 에 등록 (TTL = 원 exp 까지). execution.completed / failed / cancelled 발송
   * 후 호출.
   *
   * Redis 미가용 시 no-op + warn 로그. blacklist 가 실제로 적용되지 않는 환경임을 시스템 관리자가
   * 인지할 수 있도록 명시.
   */
  async revokePerExecution(jti: string, ttlSec: number): Promise<void> {
    if (!jti) return;
    if (!this.redis) {
      this.logger.warn(
        `InteractionTokenService: Redis 미가용 — jti=${jti} blacklist 등록 skip (fail-open). ` +
          '단명 토큰의 잔여 위험은 ttl 까지.',
      );
      return;
    }
    const ttl = Math.max(1, Math.ceil(ttlSec));
    try {
      await this.redis.set(`${BLACKLIST_KEY_PREFIX}${jti}`, '1', 'EX', ttl);
    } catch (err) {
      this.logger.warn(
        `InteractionTokenService: blacklist SET 실패 — fail-open: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.metrics?.recordRedisFailOpen('token_blacklist', 'set_failed');
    }
  }

  /**
   * iext 갱신. 기존 토큰이 valid + 만료 30분 이내 일 때만 신규 발급. 기존 jti 는 blacklist 등록.
   *
   * 호출 측이 execution alive 여부를 별도 검증해야 한다 (본 메서드는 토큰 자체만 검증).
   */
  async refreshPerExecution(
    oldToken: string,
  ): Promise<
    | IssuePerExecutionResult
    | { valid: false; reason: VerifyResult['reason'] | 'not_in_window' }
  > {
    const verifyResult = await this.verifyPerExecution(oldToken);
    if (!verifyResult.valid) {
      return { valid: false, reason: verifyResult.reason };
    }
    // 만료까지 남은 시간 추출
    const jwtPart = oldToken.slice(IEXT_PREFIX.length);
    const decoded = (() => {
      try {
        return verify(jwtPart, this.secret, {
          algorithms: ['HS256'],
          audience: INTERACTION_TOKEN_AUDIENCE,
        }) as { sub: string; exp: number; jti: string };
      } catch {
        return null;
      }
    })();
    if (!decoded) return { valid: false, reason: 'malformed' };
    const remainingSec = decoded.exp - Math.floor(Date.now() / 1000);
    if (remainingSec > IEXT_REFRESH_WINDOW_SEC) {
      return { valid: false, reason: 'not_in_window' };
    }
    // 기존 jti blacklist + 신규 발급. ExecutionToken row 도 삭제해 향후 revokeAllForExecution 시
    // 이미 blacklist 된 jti 재처리 회피.
    await this.revokePerExecution(decoded.jti, Math.max(1, remainingSec));
    if (this.executionTokenRepository) {
      try {
        await this.executionTokenRepository.delete({ jti: decoded.jti });
      } catch (err) {
        this.logger.warn(
          `InteractionTokenService: execution_token DELETE 실패 — fail-open: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return this.issuePerExecution(decoded.sub);
  }

  /**
   * [Spec EIA §3.3 EIA-AU-04] terminal event 발송 시 호출 — 해당 execution 의 모든 jti 를
   * Redis blacklist 에 즉시 등록. 등록 후 ExecutionToken row 도 삭제 (재처리 회피).
   *
   * Repository 미주입 또는 jti 0건 시 no-op. Redis 미가용 시 fail-open (warn 로그만).
   */
  async revokeAllForExecution(
    executionId: string,
  ): Promise<{ revoked: number }> {
    if (!this.executionTokenRepository) {
      return { revoked: 0 };
    }
    const tokens = await this.executionTokenRepository.find({
      where: { executionId },
      select: { jti: true, expAt: true },
    });
    // iext 토큰을 발급하지 않은 execution (모든 수동/스케줄 실행) 은 여기서 끝 — terminal event
    // 마다 호출되므로 불필요한 DELETE 쿼리를 피해 단일 인덱스 lookup 으로 비용을 제한한다.
    if (tokens.length === 0) {
      return { revoked: 0 };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    let revoked = 0;
    for (const token of tokens) {
      const expSec = Math.floor(token.expAt.getTime() / 1000);
      const ttl = expSec - nowSec;
      if (ttl <= 0) continue; // 이미 자연 만료 — Redis 등재 불필요
      await this.revokePerExecution(token.jti, ttl);
      revoked++;
    }
    try {
      await this.executionTokenRepository.delete({ executionId });
    } catch (err) {
      this.logger.warn(
        `InteractionTokenService: execution_token bulk DELETE 실패: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return { revoked };
  }

  /**
   * [Spec EIA §3.4 EIA-RL-06 / §9.3 / §Rationale R15] terminal revoke 의 at-least-once 보강 —
   * reconciliation sweep. 이미 terminal(completed/failed/cancelled) 인데 `execution_token` row 가
   * 잔존하는 execution 을 찾아 `revokeAllForExecution` 을 재호출한다.
   *
   * live fast-path(`NotificationFanout`)가 process 재시작/크래시(버퍼 없는 RxJS Subject 소실)나
   * Redis 일시 장애(fail-open)로 누락한 revoke 를 회수하는 durable 경로다. `execution_token` 자체가
   * outbox 역할을 하므로 별도 outbox 테이블이 없고, `revokeAllForExecution` 이 idempotent(blacklist
   * SET·row DELETE 재실행 무해)라 live 경로와 중복 sweep 돼도 안전하다.
   *
   * 호출자: `TerminalRevokeReconcilerService` (BullMQ repeatable scheduler — 멀티 인스턴스 전역 1회).
   * Repository 미주입 시 no-op.
   *
   * @param batchLimit 단일 sweep 당 처리 execution 수 상한 (기본 `RECONCILE_BATCH_LIMIT`=500).
   *   `[1, RECONCILE_BATCH_MAX]` 로 clamp 된다. 잔존이 상한을 넘으면 다음 tick 에서 이어 처리.
   */
  async reconcileTerminalRevocations(
    batchLimit = RECONCILE_BATCH_LIMIT,
  ): Promise<{ swept: number; revoked: number }> {
    if (!this.executionTokenRepository) {
      return { swept: 0, revoked: 0 };
    }
    const safeLimit = Math.min(
      Math.max(1, Math.floor(batchLimit)),
      RECONCILE_BATCH_MAX,
    );
    const rows = await this.executionTokenRepository
      .createQueryBuilder('et')
      .innerJoin('et.execution', 'e')
      .where('e.status IN (:...terminal)', {
        terminal: RECONCILE_TERMINAL_STATUSES,
      })
      .select('et.executionId', 'executionId')
      .distinct(true)
      .limit(safeLimit)
      .getRawMany<{ executionId: string }>();

    // execution 단위 bounded-concurrency 병렬 — 직렬 N+1 왕복(최악 배치 수백건)을 완화한다.
    // per-execution revoke 는 idempotent·fail-open 이라 병렬·중복 안전. (revokeAllForExecution
    // 내부의 per-jti SET 은 보통 1~2건이라 추가 병렬화 불요.)
    let revoked = 0;
    const results = await processInBatches(
      rows,
      RECONCILE_CONCURRENCY,
      ({ executionId }) => this.revokeAllForExecution(executionId),
    );
    results.forEach((r, idx) => {
      if (r.status === 'fulfilled') {
        revoked += r.value.revoked;
      } else {
        this.logger.warn(
          `InteractionTokenService: reconcile revoke 실패 (executionId=${rows[idx].executionId}) — fail-open: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`,
        );
      }
    });
    if (rows.length > 0) {
      this.logger.log(
        `terminal-revoke reconciliation: ${rows.length} execution(s) swept, ${revoked} jti revoked`,
      );
    }
    return { swept: rows.length, revoked };
  }

  /**
   * [Spec EIA §3.4 EIA-RL-07 / §R19] 공개 위젯 idle-wait 회수 대상 execution 조회 — 익명
   * (`trigger.auth_config_id IS NULL`) execution 중 `waiting_for_input` 이고 **발급된 모든
   * interaction 토큰이 영구 만료**(`MAX(exp_at) < now - grace`)된 것.
   *
   * per_execution 접근만 `execution_token` row 를 남기므로(EIA-AU-04) row 존재 자체가 per_execution
   * 증거 — 별도 토큰 family 필터 불요. `MAX(exp_at)`(가장 늦게 만료되는 토큰)마저 grace 이전이면
   * 전량 만료 ⇔ refresh 불가 ⇔ un-continuable(§R19 판정 신호). reconcileTerminalRevocations 와
   * **동일 QueryBuilder 패턴**이되 대상 상태(terminal→waiting)·조건(aggregate + trigger join)이 다르다.
   *
   * 고객 요청 승인을 기다리는 실행은 뺀다. 결정은 며칠 뒤에 올 수 있어 그 사이 토큰이 모두 만료된다. 반영한 뒤에도 같은
   * grace 만큼 두어 고객이 결과를 볼 시간을 남긴다(CLE-SOP-APPROVAL 「실행 유지」).
   *
   * @returns 회수 대상 executionId 목록(batchLimit clamp). 호출자(reaper)가 engine cancel + token revoke 오케스트레이션.
   */
  async findIdleWebChatExecutionIds(
    graceMs: number,
    batchLimit = WEBCHAT_IDLE_REAP_BATCH_LIMIT,
  ): Promise<string[]> {
    if (!this.executionTokenRepository) return [];
    const safeLimit = Math.min(
      Math.max(1, Math.floor(batchLimit)),
      RECONCILE_BATCH_MAX,
    );
    const threshold = new Date(Date.now() - Math.max(0, graceMs));
    // `INNER JOIN e.trigger` 는 **의도적 보수 선택**(review W2): 회수는 trigger 를 join 해
    // `auth_config_id IS NULL`(공개 익명 위젯) 임을 **확인 가능한** execution 에만 적용한다.
    // trigger 가 삭제된(`trigger_id ON DELETE SET NULL`) execution 은 익명성을 증명할 수 없으므로
    // (인증 트리거였을 수도) 본 위젯 reaper 의 provable 범위 밖 — LEFT JOIN 으로 넓히면 비-위젯
    // execution 을 오회수할 위험이 있다. trigger 삭제로 고아가 된 활성 waiting execution 은 별개
    // 관심사(trigger/workflow 삭제 시 cascade·가드)로 다룬다.
    const rows = await this.executionTokenRepository
      .createQueryBuilder('et')
      .innerJoin('et.execution', 'e')
      .innerJoin('e.trigger', 't')
      .where('e.status = :waiting', {
        waiting: ExecutionStatus.WAITING_FOR_INPUT,
      })
      .andWhere('t.authConfigId IS NULL')
      .andWhere(
        `NOT ${sopApprovalHoldSql({ executionId: 'e.id', graceMs: ':approvalGraceMs' })}`,
        { approvalGraceMs: Math.max(0, graceMs) },
      )
      .groupBy('et.executionId')
      .having('MAX(et.expAt) < :threshold', { threshold })
      .select('et.executionId', 'executionId')
      .limit(safeLimit)
      .getRawMany<{ executionId: string }>();
    return rows.map((r) => r.executionId);
  }

  // ===========================================================
  // per_trigger (itk_*)
  // ===========================================================

  /**
   * 신규 per-trigger opaque 토큰 생성. Trigger.config.interaction.triggerToken 에 저장 권장.
   * 토큰 자체에는 trigger id 정보 없음 — 호출 시 expected 토큰과 timing-safe 비교.
   */
  issuePerTrigger(): string {
    return newPerTriggerToken();
  }

  /**
   * per-trigger 토큰 검증. timing-safe compare. 두 토큰의 길이가 다르면 두 hash 의 timing-safe
   * 비교로 통일 (length leak 차단).
   */
  verifyPerTrigger(token: string, expected: string): boolean {
    if (typeof token !== 'string' || typeof expected !== 'string') return false;
    if (!token.startsWith(ITK_PREFIX) || !expected.startsWith(ITK_PREFIX)) {
      return false;
    }
    const hashedToken = createHash('sha256').update(token).digest();
    const hashedExpected = createHash('sha256').update(expected).digest();
    return timingSafeEqual(hashedToken, hashedExpected);
  }
}
