import { sopAgentNodeConfigSchema } from '../../../nodes/ai/sop-agent/sop-agent.schema';
import { withEnv } from '../../../shared/testing/env';
import {
  SOP_TOOL_TARGET_LOCK_MS,
  SOP_TOOL_TARGET_LOCK_MS_DEFAULT,
  SOP_TOOL_TIMEOUT_MAX_SEC,
  sopToolTargetLockMs,
} from './sop-tool.config';
import { SopToolModule } from './sop-tool.module';

describe('sopToolTargetLockMs', () => {
  it.each([undefined, '', '  '])('uses 120 s when the value is %p', (raw) => {
    expect(sopToolTargetLockMs({ SOP_TOOL_TARGET_LOCK_MS: raw })).toBe(
      SOP_TOOL_TARGET_LOCK_MS_DEFAULT,
    );
    expect(SOP_TOOL_TARGET_LOCK_MS_DEFAULT).toBe(120_000);
  });

  it.each(['120000', ' 300000 '])('accepts %p', (raw) => {
    expect(sopToolTargetLockMs({ SOP_TOOL_TARGET_LOCK_MS: raw })).toBe(
      Number(raw.trim()),
    );
  });

  it.each(['abc', '0', '-1', '1.5', '1e400', '9007199254740993'])(
    'refuses %p as a configuration error',
    (raw) => {
      expect(() =>
        sopToolTargetLockMs({ SOP_TOOL_TARGET_LOCK_MS: raw }),
      ).toThrow(/SOP_TOOL_TARGET_LOCK_MS/);
    },
  );

  it('refuses a lock shorter than the maximum tool timeout', () => {
    expect(() =>
      sopToolTargetLockMs({ SOP_TOOL_TARGET_LOCK_MS: '119999' }),
    ).toThrow(/maximum SOP tool timeout/);
  });

  it('keeps the timeout maximum in step with the SOP agent node schema', () => {
    const field = sopAgentNodeConfigSchema.shape.toolTimeoutSec;
    expect(field.safeParse(SOP_TOOL_TIMEOUT_MAX_SEC).success).toBe(true);
    expect(field.safeParse(SOP_TOOL_TIMEOUT_MAX_SEC + 1).success).toBe(false);
  });
});

describe('SopToolModule target lock provider', () => {
  type FactoryProvider = { provide: unknown; useFactory: () => unknown };

  function lockProvider(): FactoryProvider {
    const providers = Reflect.getMetadata(
      'providers',
      SopToolModule,
    ) as unknown[];
    const found = providers.find(
      (p): p is FactoryProvider =>
        typeof p === 'object' &&
        p !== null &&
        (p as FactoryProvider).provide === SOP_TOOL_TARGET_LOCK_MS,
    );
    if (!found) throw new Error('target lock provider missing');
    return found;
  }

  it('reads the server setting and fails startup on a bad value', () => {
    withEnv({ SOP_TOOL_TARGET_LOCK_MS: '180000' }, () =>
      expect(lockProvider().useFactory()).toBe(180_000),
    );
    withEnv({ SOP_TOOL_TARGET_LOCK_MS: '1000' }, () =>
      expect(() => lockProvider().useFactory()).toThrow(
        /SOP_TOOL_TARGET_LOCK_MS/,
      ),
    );
  });
});
