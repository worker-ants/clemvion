import { resolveServiceName } from './service-name';

describe('resolveServiceName', () => {
  it.each([
    ['미설정', undefined, 'clemvion-backend'],
    ['빈 문자열', '', 'clemvion-backend'],
    ['지정값', 'worker', 'worker'],
  ])('%s', (_name, configured, expected) => {
    expect(resolveServiceName({ OTEL_SERVICE_NAME: configured })).toBe(
      expected,
    );
  });
});
