import {
  pickContainerBodyTargets,
  pickIterationEntryIds,
} from './container-internal-edges';
import { edge } from '../__test-utils__/precheck-fixtures';

describe('회차가 시작하는 본문 노드', () => {
  const childIds = new Set(['a', 'b']);
  const internal = [edge('a', 'out', 'b')];

  it('body 연결선이 가리키는 본문 노드에서 시작한다', () => {
    const targets = pickContainerBodyTargets('c', [
      edge('c', 'body', 'b'),
      edge('c', 'done', 'x'),
      edge('d', 'body', 'a'),
    ]);
    expect([...targets]).toEqual(['b']);
    expect([...pickIterationEntryIds(targets, childIds, internal)]).toEqual([
      'b',
    ]);
  });

  it('body 연결선이 없으면 들어오는 본문 연결선이 없는 노드에서 시작한다', () => {
    expect([...pickIterationEntryIds(new Set(), childIds, internal)]).toEqual([
      'a',
    ]);
  });

  it('body 연결선이 본문 밖만 가리키면 시작할 노드가 없다', () => {
    expect(pickIterationEntryIds(new Set(['x']), childIds, internal).size).toBe(
      0,
    );
  });
});
