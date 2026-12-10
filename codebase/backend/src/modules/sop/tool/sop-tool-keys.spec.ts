import { createHash } from 'node:crypto';
import {
  actionKeyString,
  idempotencyKeyOf,
  targetKeyString,
} from './sop-tool-keys';

const key = {
  executionId: 'e-1',
  nodeId: 'n-1',
  caseId: 'c-1',
  pendingActionId: 'p-1',
};

describe('sop tool keys', () => {
  it('joins the four action key parts in a fixed order', () => {
    expect(actionKeyString(key)).toBe('["e-1","n-1","c-1","p-1"]');
  });

  it('keeps parts apart even when they contain separators', () => {
    expect(actionKeyString({ ...key, nodeId: 'n","c' })).not.toBe(
      actionKeyString({ ...key, caseId: 'n","c' }),
    );
  });

  it('derives the Idempotency-Key as sha256 hex of the action key', () => {
    expect(idempotencyKeyOf(key)).toBe(
      createHash('sha256').update('["e-1","n-1","c-1","p-1"]').digest('hex'),
    );
  });

  it('builds a target key only when the runner passed one', () => {
    expect(targetKeyString('i-1', 'POST /returns', undefined)).toBeNull();
    expect(targetKeyString('i-1', 'POST /returns', [])).toBeNull();
    expect(targetKeyString('i-1', 'POST /returns', ['A-1', 'item-2'])).toBe(
      '["i-1","POST /returns","A-1","item-2"]',
    );
  });
});
