import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import type { DataSource } from 'typeorm';

import { User } from '../src/modules/users/entities/user.entity';
import { UsersService } from '../src/modules/users/users.service';
import { uniqueEmail, uniqueName } from './helpers/db';
import {
  openSopToolDataSource,
  unusedDependency,
} from './helpers/sop-tool-executor';

/**
 * 인증 메일 발송이 실패한 가입의 계정 삭제 조건을 실제 Postgres 로 확인한다(CLE-ACCT-SIGNIN-SIGNUP 「가입 처리」,
 * REQ-SIGNIN-097). e2e 서버는 메일을 보내지 않는 전송 방식이라 발송 실패를 HTTP 로 만들 수 없다. 발송 실패 때 이
 * 삭제를 부르고 에러를 돌려주는 흐름은 `auth.service.spec.ts` 가 본다.
 */
describe('가입 인증 메일 발송 실패 — 계정 삭제 조건 (e2e)', () => {
  let ds: DataSource;
  let users: UsersService;

  beforeAll(async () => {
    ds = await openSopToolDataSource();
    users = new UsersService(
      ds.getRepository(User),
      unusedDependency('S3Service'),
    );
  });

  afterAll(async () => {
    await ds.destroy();
  });

  async function insertUser(emailVerified: boolean, tokenHash: string) {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO "user" (id, email, name, email_verified, email_verify_token) VALUES ($1, $2, $3, $4, $5)`,
      [id, uniqueEmail('signup-mail'), 'Signup', emailVerified, tokenHash],
    );
    return id;
  }

  async function exists(id: string): Promise<boolean> {
    return ds.getRepository(User).existsBy({ id });
  }

  it('이메일 인증 전이고 토큰이 그대로인 계정만 지운다', async () => {
    const hash = randomUUID();
    const target = await insertUser(false, hash);
    const other = await insertUser(false, hash);

    await expect(users.deleteUnverifiedSignup(target, hash)).resolves.toBe(
      true,
    );

    expect(await exists(target)).toBe(false);
    expect(await exists(other)).toBe(true);
  });

  it('인증을 마친 계정과 토큰이 바뀐 계정은 남긴다', async () => {
    const hash = randomUUID();
    const verified = await insertUser(true, hash);
    const resent = await insertUser(false, randomUUID());

    await expect(users.deleteUnverifiedSignup(verified, hash)).resolves.toBe(
      false,
    );
    await expect(users.deleteUnverifiedSignup(resent, hash)).resolves.toBe(
      false,
    );

    expect(await exists(verified)).toBe(true);
    expect(await exists(resent)).toBe(true);
  });

  it('그사이 워크스페이스 멤버가 된 계정은 남긴다', async () => {
    const hash = randomUUID();
    const owner = await insertUser(true, randomUUID());
    const member = await insertUser(false, hash);
    const workspaceId = randomUUID();
    await ds.query(
      `INSERT INTO workspace (id, name, slug, type, owner_id) VALUES ($1, $2, $3, 'team', $4)`,
      [
        workspaceId,
        uniqueName('SIGNUP'),
        uniqueName('signup').toLowerCase(),
        owner,
      ],
    );
    await ds.query(
      `INSERT INTO workspace_member (id, workspace_id, user_id, role, joined_at) VALUES ($1, $2, $3, 'viewer', NOW())`,
      [randomUUID(), workspaceId, member],
    );

    await expect(users.deleteUnverifiedSignup(member, hash)).resolves.toBe(
      false,
    );

    expect(await exists(member)).toBe(true);
  });
});
