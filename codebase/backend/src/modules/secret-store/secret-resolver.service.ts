import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { SecretStore } from './entities/secret-store.entity';
import { isSecretRef } from './secret-ref';
import { decryptSecret, encryptSecret, parseMasterKey } from './secret-crypto';

/**
 * `rotate` 가 다른 워크스페이스 소유의 기존 행을 만났다. 전용 에러 코드가 없는 내부 오류다
 * (전역 필터가 `INTERNAL_ERROR` 500 으로 낸다). 메시지는 고정 문구이고 참조 · 워크스페이스는 물론
 * «다른 워크스페이스» 라는 사실도 싣지 않는다. 채팅 채널 설정이 이 메시지를 화면에 보이는
 * `chat_channel_last_error` 에 저장할 수 있어서다. 자세한 내용은 서버 로그에 있다.
 */
export class SecretWorkspaceMismatchError extends Error {
  constructor() {
    super(
      'SecretResolverService.rotate: 기존 비밀 행을 교체하지 않았습니다. 서버 로그를 확인하세요.',
    );
    this.name = 'SecretWorkspaceMismatchError';
  }
}

/**
 * Secret store 의 단일 진입점.
 *
 * SoT: `spec/conventions/secret-store.md §2 SecretResolver 인터페이스`.
 *
 * 모든 도메인 모듈 (triggers / chat-channel / external-interaction / 향후 cafe24·OAuth) 은 본 service
 * 를 경유해 자격증명을 읽고 쓴다 — config JSONB / 로그 / metric 에 plaintext 노출 금지.
 *
 * 마스터키 (`ENCRYPTION_KEY`) 는 onModuleInit 단계에서 1회 parse — fail-fast.
 */
@Injectable()
export class SecretResolverService implements OnModuleInit {
  private readonly logger = new Logger(SecretResolverService.name);
  private masterKey: Buffer | null = null;

  constructor(
    @InjectRepository(SecretStore)
    private readonly repository: Repository<SecretStore>,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    const raw =
      this.config.get<string>('llm.encryptionKey') ??
      process.env.ENCRYPTION_KEY ??
      '';
    this.masterKey = parseMasterKey(raw);
    this.logger.log(
      'SecretResolverService initialized — ENCRYPTION_KEY validated (32 byte).',
    );
  }

  /** 부팅 후 호출 — masterKey 가 null 이면 모듈 init 이 fail-fast 했어야 함. */
  private getKey(): Buffer {
    if (!this.masterKey) {
      throw new Error(
        'SecretResolverService: masterKey 미초기화 — onModuleInit 가 실행되지 않았거나 fail 했습니다.',
      );
    }
    return this.masterKey;
  }

  private assertRefFormat(ref: string): void {
    if (!isSecretRef(ref)) {
      // 평문을 에러 메시지 · 로그에 싣지 않는다(CLE-INT-SECRET 「규칙」 18). 이 예외는
      // `chat_channel_last_error` 에 저장될 수 있고, 호출자가 ref 자리에 평문 시크릿을 잘못
      // 넘기면 입력의 어느 글자든 그 필드로 간다. 그래서 입력 글자는 싣지 않고 길이와
      // `secret://` 접두 일치 여부만 싣는다(NERV Task `CLE-T-CQDP71`. 종전에는 앞 8자를 실었다).
      // `isSecretRef` 가 `value is string` 타입가드라 이 false branch 에서 `ref` 는
      // `never` 로 좁혀진다. `never` 는 bottom type 이라 `string` 에 그대로 대입되므로
      // 캐스트가 필요 없다 — 종전의 `as unknown as string` 은
      // no-unnecessary-type-assertion 이 지목한 대로 불필요했고, 제거해도
      // `nest build` 가 통과한다(2026-08-09 lint 정리에서 실측 확인).
      const refStr: string = ref;
      throw new Error(
        `SecretResolverService: invalid ref format — CLE-INT-SECRET 「규칙」 형식 위반 (input length=${refStr.length}, has_scheme_prefix=${refStr.startsWith('secret://')}).`,
      );
    }
  }

  /**
   * ref → plaintext. 미존재 시 NotFoundException.
   *
   * 메시지는 고정 문구이고 참조는 서버 로그에만 남긴다. 채팅 채널 어댑터의 실패 원문으로 화면에
   * 보이는 `chat_channel_last_error` 에 저장될 수 있어서다(`SecretWorkspaceMismatchError` 와
   * 같은 이유, NERV Task `CLE-T-H0GF4K`). 미존재 분기에는 행이 없어 워크스페이스 id 는 모른다.
   *
   * @param manager 호출자가 이미 연 트랜잭션의 매니저. 주면 그 트랜잭션 안에서 읽는다. 트리거 설정 잠금을 쥔
   *   트랜잭션 안에서 부를 때 넘긴다 — 이유는 {@link SecretResolverService.rotate} 의 같은 인자와 같다.
   */
  async resolve(ref: string, manager?: EntityManager): Promise<string> {
    this.assertRefFormat(ref);
    const repository = manager
      ? manager.getRepository(SecretStore)
      : this.repository;
    const row = await repository.findOne({ where: { ref } });
    if (!row) {
      this.logger.warn(`SecretResolver.resolve 미존재 (ref=${ref})`);
      throw new NotFoundException('Secret not found');
    }
    try {
      return decryptSecret(this.getKey(), ref, row.encrypted);
    } catch (err) {
      // SS-SE-05: plaintext 미기록, ref + workspaceId 만.
      this.logger.error(
        `SecretResolver.resolve 복호화 실패 (ref=${ref}, workspace=${row.workspaceId}): ${err instanceof Error ? err.message : String(err)}`,
      );
      // 원본 crypto 에러 상세(예: "Unsupported state or unable to authenticate data")를
      // 호출 스택에 노출하지 않도록 추상화된 에러로 교체.
      //
      // `cause` 비부착 — 기준의 정본은
      // [에러를 감쌀 때 `Error.cause` 를 붙이는 기준](CLE-OBS-LOGGING#에러를-감쌀-때-errorcause-를-붙이는-기준) 이고,
      // 이 자리가 그 절이 지목하는 **비부착 사례**다. **조건 1 이 성립하지 않는다**: 위
      // `message`(`'Secret decryption failed'`)가 원본을 일부러 담지 않으므로, `cause` 를
      // 달면 그 비노출 의도가 무효화된다. 두 조건을 모두 만족해야 붙이므로 조건 1 이 거짓인 시점에
      // 조건 2 는 판정 불요다 (형제 4곳이 "조건 1 — … 조건 2 — …" 두 줄인 것과 형식이 다른 이유 —
      // `expression-resolver.service.ts`/`.spec.ts` · `code.handler.ts`/`.spec.ts`).
      //
      // 아래 "서버 로그에만 남는 것도 아니다" 는 **조건 1 판정의 보조 근거**일 뿐 판정축이
      // 아니다 — 정본은 "소비처가 직렬화하는가" 를 기준으로 삼는 안을 **명시적으로
      // 기각**했다(소비처가 늘면 판정이 뒤집히는 기준이라서). 판정은 위 조건 1 하나로 끝났고,
      // 아래는 "그러니 로그만 보면 된다" 는 반론을 미리 막는 문단이다.
      //
      // 그래서 `preserve-caught-error`(eslint 10 recommended)를 여기서만 끈다. 이 경로의
      // 에러가 서버 로그에만 남는 것도 아니다 — `#814`(SSRF 메시지 일반화)에서 "서버
      // 로그니까 안전" 이 오전제로 반증됐고, 노드 에러는 Activity API 로 사용자에게 노출된다.
      // 원본 상세는 바로 위 `logger.error` 로만 남긴다(SS-SE-05: ref + workspaceId,
      // plaintext 미기록).
      // eslint-disable-next-line preserve-caught-error -- cause 보존 시 crypto 에러 상세가 Activity API 로 노출됨 (SS-SE-05, `#814` 근거)
      throw new Error('Secret decryption failed');
    }
  }

  /**
   * 평문이 문자열이 아니거나 비었거나 공백만 있으면 throw 한다(NERV Task `CLE-T-94Z6A5`). 저장소를 읽거나 쓰기
   * 전에 거부하므로 행을 만들거나 바꾸지 않는다. 메시지는 고정 문구이고 참조는 로그에만 남긴다(값은 싣지 않는다).
   * 앞뒤 공백이 붙은 비지 않은 값은 그대로 받는다. 형식 판정은 호출부 몫이다. 사고 경위는 채팅 채널 R-CC-21 에 있다.
   */
  private assertNonBlankPlaintext(
    method: 'store' | 'rotate',
    ref: string,
    plaintext: unknown,
  ): void {
    const kind = describeBlankKind(plaintext);
    if (kind === null) return;
    this.logger.warn(
      `SecretResolver.${method} 거부: 평문이 빈 값 (ref=${ref}, kind=${kind})`,
    );
    throw new Error(
      `SecretResolverService.${method}: 빈 값은 저장하지 않습니다.`,
    );
  }

  /**
   * plaintext 를 새 row 로 저장. 이미 존재하는 ref 면 throw. 메시지에 ref 를 싣지 않고 로그에만
   * 남긴다([시크릿 저장소 「규칙」](CLE-INT-SECRET#규칙) 18). 빈 평문은
   * {@link SecretResolverService.assertNonBlankPlaintext} 가 거부한다.
   */
  async store(
    ref: string,
    workspaceId: string,
    plaintext: string,
  ): Promise<void> {
    this.assertRefFormat(ref);
    this.assertNonBlankPlaintext('store', ref, plaintext);
    const existing = await this.repository.findOne({ where: { ref } });
    if (existing) {
      // 메시지에 참조를 싣지 않는다(`resolve` 의 미존재 분기와 같다). 참조는 로그에만 남긴다.
      this.logger.warn(
        `SecretResolver.store 거부: 이미 존재 (ref=${ref}, workspace=${existing.workspaceId})`,
      );
      throw new Error(
        'SecretResolverService.store: ref 이미 존재 — rotate() 를 사용하세요.',
      );
    }
    const encrypted = encryptSecret(this.getKey(), ref, plaintext);
    await this.repository.insert({ ref, workspaceId, encrypted });
  }

  /**
   * plaintext 를 newPlaintext 로 교체 (UPSERT). 기존 행의 `workspaceId` 가 인자와 다르면
   * {@link SecretWorkspaceMismatchError} 를 던지고 값과 소유를 바꾸지 않는다.
   *
   * 종전엔 기존 행의 `workspace_id` 까지 인자 값으로 덮어써서, 다른 워크스페이스의 참조로 부르면 그
   * 비밀과 소유가 함께 넘어갔다(NERV Task `CLE-T-M9QKKX` 의 재현). 확인은 행의 값과 인자만 비교한다.
   * 리소스 테이블을 보지 않으므로 scope 와 무관하다. 애플리케이션 경로에서는 한 번 들어간 행의
   * `workspace_id` 가 이제 바뀌지 않으므로 확인과 갱신 사이에 그 값이 달라지는 경합은 없다. 운영 SQL
   * 이 이 컬럼을 바꾸는 경우는 이 보장 밖이다.
   *
   * 오류 메시지에는 참조 · 워크스페이스 id 를 싣지 않는다. 호출자가 그 메시지를 화면에 보이는
   * 필드(`chat_channel_last_error` 등)에 저장할 수 있어서다. 둘은 서버 로그에만 남긴다.
   *
   * 빈 평문은 저장소를 읽기 전에 거부한다({@link SecretResolverService.assertNonBlankPlaintext}).
   *
   * @param manager 호출자가 이미 연 트랜잭션의 매니저. 주면 읽기와 쓰기를 그 트랜잭션 안에서 한다.
   *   트리거 설정 잠금(advisory lock)을 쥔 트랜잭션 안에서 부를 때 넘긴다 — 생략하면 풀에서 연결을 하나 더
   *   빌려 잠금 보유자가 연결 둘을 쥐고, 같은 트리거를 기다리는 요청이 풀을 채우면 서로 기다린다. 넘기면 시크릿
   *   쓰기가 호출자의 커밋 · 롤백을 함께 따른다(NERV Task `CLE-T-M6PERB`).
   */
  async rotate(
    ref: string,
    workspaceId: string,
    newPlaintext: string,
    manager?: EntityManager,
  ): Promise<void> {
    this.assertRefFormat(ref);
    this.assertNonBlankPlaintext('rotate', ref, newPlaintext);
    const repository = manager
      ? manager.getRepository(SecretStore)
      : this.repository;
    const existing = await repository.findOne({ where: { ref } });
    if (existing && existing.workspaceId !== workspaceId) {
      this.logger.error(
        `SecretResolver.rotate 거부 — 기존 행의 워크스페이스가 다르다 (ref=${ref}, stored workspace=${existing.workspaceId}, caller workspace=${workspaceId}).`,
      );
      throw new SecretWorkspaceMismatchError();
    }
    const encrypted = encryptSecret(this.getKey(), ref, newPlaintext);
    if (existing) {
      await repository.update({ ref }, { encrypted, updatedAt: new Date() });
    } else {
      await repository.insert({ ref, workspaceId, encrypted });
    }
  }

  /**
   * 미존재 ref 는 noop.
   *
   * @param manager 호출자가 이미 연 트랜잭션의 매니저. 주면 그 트랜잭션 안에서 지운다. 트리거 설정 잠금을 쥔
   *   트랜잭션 안에서 부를 때 넘긴다 — 이유는 {@link SecretResolverService.rotate} 의 같은 인자와 같다.
   */
  async delete(ref: string, manager?: EntityManager): Promise<void> {
    this.assertRefFormat(ref);
    const repository = manager
      ? manager.getRepository(SecretStore)
      : this.repository;
    await repository.delete({ ref });
  }

  /** validation 용. */
  async exists(ref: string): Promise<boolean> {
    if (!isSecretRef(ref)) return false;
    const count = await this.repository.count({ where: { ref } });
    return count > 0;
  }

  /**
   * 리소스 단위 cleanup — 접두 `secret://<scope>/<resourceId>/` 아래 ref 를 전부 지운다.
   * 워크스페이스 단위 접두는 없다 — 워크스페이스 삭제도 **트리거마다** 이 함수를 부른다
   * (spec `secret-store.md` §2.1 · §5.3).
   *
   * 예: `deleteByPrefix('secret://triggers/{id}/')` — 해당 trigger 의 모든 secret.
   *
   * ## LIKE 메타문자를 거부하는 이유
   *
   * 아래 쿼리는 prefix 를 `LIKE` 패턴으로 쓴다. TypeORM 파라미터 바인딩이라 **SQL
   * 인젝션은 아니지만**, prefix 에 `%`(임의 문자열)나 `_`(임의 1글자)가 섞이면 의도보다
   * **넓게 지워진다** — 삭제는 되돌릴 수 없어서 방향이 나쁘다.
   *
   * 이 보호는 호출부가 몇 곳이고 어떤 접두를 넘기는지에 기대지 않는다. 호출부가 조립하는 접두
   * (예: `secret://triggers/{uuid}/`)에 메타문자가 들어갈 수 없다고 주석으로 적어 두는 방법도 있지만,
   * 그 말은 호출부 목록이 그대로일 때만 맞는다. 사용자 입력이 섞인 접두를 넘기는 호출부가 새로 생기면
   * 주석은 아무것도 막지 못한다. 그래서 위의 `secret://` 접두사 검사와 같은 형태로 **입력 자체를
   * 거부**한다. 호출부가 늘거나 바뀌어도 넓게 지우는 일은 이 검사가 막는다(NERV Task `CLE-T-1KJZNM`).
   *
   * 이스케이프(`\\%` + `ESCAPE`)가 아니라 거부인 이유: 이 API 의 prefix 는 내부에서
   * 조립하는 식별자 경로라 메타문자가 **정당하게 필요한 경우가 없다.** 이스케이프는
   * 없는 유스케이스를 위해 표면을 넓히는 쪽이다.
   */
  async deleteByPrefix(prefix: string): Promise<number> {
    if (!prefix.startsWith('secret://')) {
      throw new Error(
        `deleteByPrefix: prefix 는 'secret://' 로 시작해야 합니다 (받음: "${prefix}").`,
      );
    }
    if (/[%_\\]/.test(prefix)) {
      throw new Error(
        `deleteByPrefix: prefix 에 LIKE 메타문자(% _ \\)를 쓸 수 없습니다 — ` +
          `의도보다 넓은 범위가 삭제될 수 있습니다 (받음: "${prefix}").`,
      );
    }
    const result = await this.repository
      .createQueryBuilder()
      .delete()
      .where('ref LIKE :prefix', { prefix: `${prefix}%` })
      .execute();
    return result.affected ?? 0;
  }
}

/** 평문이 저장할 수 없는 값이면 그 종류를, 저장해도 되면 null 을 돌려준다. */
function describeBlankKind(plaintext: unknown): string | null {
  if (typeof plaintext !== 'string') {
    return `non-string(${plaintext === null ? 'null' : typeof plaintext})`;
  }
  if (plaintext === '') return 'empty';
  if (plaintext.trim() === '') return 'whitespace-only';
  return null;
}
