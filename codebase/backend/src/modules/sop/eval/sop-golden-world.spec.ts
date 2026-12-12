import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSopGoldenWorld } from './sop-golden-world';
import { SOP_GOLDEN_EVAL_DIR } from './sop-golden-scenario';

/**
 * 픽스처 역할(`roles`)을 identity 에서 떼어 내는 규칙과 `roles` 스키마 경계.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「픽스처 역할」.
 */
describe('loadSopGoldenWorld — principals 의 roles', () => {
  const dirs: string[] = [];

  /** 픽스처를 임시 폴더로 복사하고 principals.yaml 만 바꾼다. */
  function worldDirWith(principalsYaml: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'sop-golden-world-'));
    dirs.push(dir);
    cpSync(join(SOP_GOLDEN_EVAL_DIR, 'fixtures'), join(dir, 'fixtures'), {
      recursive: true,
    });
    writeFileSync(join(dir, 'fixtures', 'principals.yaml'), principalsYaml);
    return dir;
  }

  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  it('roles 는 identity 에서 떼어 따로 두고 identity 에는 roles 키가 없다', () => {
    const world = loadSopGoldenWorld();

    for (const principal of Object.values(world.principals)) {
      expect(principal.identity).not.toHaveProperty('roles');
      expect(principal.roles.length).toBeGreaterThan(0);
    }
    expect(world.principals.agent).toEqual({
      identity: {
        userId: 'cus_choi',
        verified: true,
        method: 'hmac',
        source: null,
      },
      roles: ['customer', 'agent'],
    });
    expect(world.principals.choi.roles).toEqual(['customer']);
  });

  it('roles 가 빈 배열이면 읽지 못한다', () => {
    const dir = worldDirWith(
      'principals:\n  kim: { userId: cus_kim, verified: true, method: hmac, source: null, roles: [] }\n',
    );

    expect(() => loadSopGoldenWorld(dir)).toThrow();
  });

  it('roles 가 없으면 읽지 못한다', () => {
    const dir = worldDirWith(
      'principals:\n  kim: { userId: cus_kim, verified: true, method: hmac, source: null }\n',
    );

    expect(() => loadSopGoldenWorld(dir)).toThrow();
  });

  it('roles 가 있는 정상 파일은 임시 폴더로 복사해도 읽힌다', () => {
    const dir = worldDirWith(
      readFileSync(
        join(SOP_GOLDEN_EVAL_DIR, 'fixtures', 'principals.yaml'),
        'utf8',
      ),
    );

    expect(Object.keys(loadSopGoldenWorld(dir).principals)).toContain('agent');
  });
});
