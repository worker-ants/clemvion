import { NODE_ID, WORKSPACE_ID } from './__test-utils__/sop-inbox-fixtures';
import { readInboxNodeModels } from './sop-inbox-model.query';

const CONFIG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const query = jest.fn();
const read = () => readInboxNodeModels({ query }, WORKSPACE_ID, [NODE_ID]);

beforeEach(() => query.mockReset());

it.each([
  [
    '설정과 모델을 그대로 쓴다',
    { llmConfigId: CONFIG_ID, model: 'chat-1' },
    { llmConfigId: CONFIG_ID, model: 'chat-1' },
  ],
  [
    '모델 이름이 표현식이면 설정의 기본 모델이다',
    { llmConfigId: CONFIG_ID, model: '{{ $vars.model }}' },
    { llmConfigId: CONFIG_ID, model: null },
  ],
  [
    '설정 ID 가 표현식이면 워크스페이스 기본 설정과 그 기본 모델이다',
    { llmConfigId: '{{ $vars.config }}', model: 'chat-1' },
    { llmConfigId: null, model: null },
  ],
  [
    '설정 ID 가 UUID 모양이 아니면 워크스페이스 기본 설정과 그 기본 모델이다',
    { llmConfigId: 'config', model: 'chat-1' },
    { llmConfigId: null, model: null },
  ],
  [
    '설정을 고르지 않았으면 기본 설정에 노드의 모델이다',
    { model: 'chat-1' },
    { llmConfigId: null, model: 'chat-1' },
  ],
  ['설정이 비었으면 기본 모델이다', null, { llmConfigId: null, model: null }],
])('%s', async (_label, config, expected) => {
  query.mockResolvedValue([{ id: NODE_ID, config }]);
  expect((await read()).get(NODE_ID)).toEqual(expected);
});

it('지워진 노드는 결과에 없다', async () => {
  query.mockResolvedValue([]);
  expect((await read()).size).toBe(0);
});

it('노드가 없는 요청은 DB 를 읽지 않는다', async () => {
  await readInboxNodeModels({ query }, WORKSPACE_ID, []);
  expect(query).not.toHaveBeenCalled();
});
