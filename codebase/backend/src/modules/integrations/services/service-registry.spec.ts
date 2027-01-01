import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  findService,
  findVariant,
  httpDefaultHeaderErrors,
  listSecretKeys,
  maskCredentials,
  SERVICE_REGISTRY,
  validateCredentials,
} from './service-registry';

/**
 * 마이그레이션이 마지막으로 정한 `integration.auth_type` 허용값. 실제 DB 의 제약은 `integration-connection-test.e2e-spec.ts` 가
 * 본다. 여기서는 인증 방식을 더하고 마이그레이션을 빠뜨린 것을 DB 없이 찾는다.
 */
function authTypesAllowedByMigrations(): string[] {
  const dir = join(__dirname, '../../../../migrations');
  const versionOf = (file: string) => Number(/^V(\d+)__/.exec(file)?.[1]);
  const definitions = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => versionOf(a) - versionOf(b))
    .flatMap((file) => {
      // DOWN 절은 주석이라 되돌릴 때의 옛 목록이 섞이지 않게 뺀다.
      const sql = readFileSync(join(dir, file), 'utf8').replace(/--.*$/gm, '');
      return [
        ...sql.matchAll(
          /ADD CONSTRAINT integration_auth_type_check\s+CHECK \(auth_type IN \(([^)]*)\)/g,
        ),
      ].map(([, list]) => list);
    });
  return [...(definitions.at(-1) ?? '').matchAll(/'([^']+)'/g)].map(
    ([, value]) => value,
  );
}

describe('service-registry — integration.auth_type CHECK', () => {
  it('저장할 수 있는 인증 방식은 모두 DB 제약에 있다', () => {
    const allowed = authTypesAllowedByMigrations();
    // 정규식이 아무것도 못 찾으면 아래 비교가 뜻을 잃는다.
    expect(allowed).toContain('oauth2');
    const offered = new Set(
      SERVICE_REGISTRY.flatMap(({ authVariants }) =>
        authVariants.map(({ authType }) => authType),
      ),
    );
    expect(
      [...offered].filter((authType) => !allowed.includes(authType)),
    ).toEqual([]);
  });
});

describe('service-registry — mcp service', () => {
  it('registers the mcp service with three auth variants', () => {
    const service = findService('mcp');
    expect(service).toBeDefined();
    expect(service?.name).toBe('MCP Server');
    const authTypes = service?.authVariants.map((v) => v.authType).sort();
    expect(authTypes).toEqual(['api_key', 'bearer_token', 'none']);
  });

  it('bearer_token variant declares { url, default_headers, token } fields', () => {
    const variant = findVariant('mcp', 'bearer_token');
    expect(variant).toBeDefined();
    const keys = variant?.fields.map((f) => f.key).sort();
    expect(keys).toEqual(['default_headers', 'token', 'url']);
  });

  it('api_key variant declares { url, default_headers, header_name, value } fields', () => {
    const variant = findVariant('mcp', 'api_key');
    const keys = variant?.fields.map((f) => f.key).sort();
    expect(keys).toEqual(['default_headers', 'header_name', 'url', 'value']);
  });

  it('none variant declares { url, default_headers } only', () => {
    const variant = findVariant('mcp', 'none');
    const keys = variant?.fields.map((f) => f.key).sort();
    expect(keys).toEqual(['default_headers', 'url']);
  });

  it('marks token (bearer_token) and value (api_key) as secrets', () => {
    expect(listSecretKeys('mcp', 'bearer_token')).toEqual(['token']);
    expect(listSecretKeys('mcp', 'api_key')).toEqual(['value']);
    expect(listSecretKeys('mcp', 'none')).toEqual([]);
  });

  it('validates required url field for every variant', () => {
    expect(
      validateCredentials('mcp', 'bearer_token', { token: 'abc' }),
    ).toEqual(['url is required']);
    expect(
      validateCredentials('mcp', 'api_key', {
        header_name: 'X-Api-Key',
        value: 'abc',
      }),
    ).toEqual(['url is required']);
    expect(validateCredentials('mcp', 'none', {})).toEqual(['url is required']);
  });

  it('passes validation for fully-specified credentials', () => {
    expect(
      validateCredentials('mcp', 'bearer_token', {
        url: 'https://mcp.example.com',
        token: 'secret',
      }),
    ).toEqual([]);
    expect(
      validateCredentials('mcp', 'api_key', {
        url: 'https://mcp.example.com',
        header_name: 'X-Api-Key',
        value: 'secret',
      }),
    ).toEqual([]);
    expect(
      validateCredentials('mcp', 'none', {
        url: 'https://mcp.example.com',
      }),
    ).toEqual([]);
  });

  it('reports missing required credential fields by key', () => {
    const errors = validateCredentials('mcp', 'api_key', {
      url: 'https://mcp.example.com',
    });
    expect(errors).toContain('header_name is required');
    expect(errors).toContain('value is required');
  });

  it('masks the secret token but keeps url visible', () => {
    const masked = maskCredentials(
      {
        url: 'https://mcp.example.com',
        token: 'super-secret',
      },
      'mcp',
      'bearer_token',
    );
    expect(masked.url).toBe('https://mcp.example.com');
    expect(masked.token).toBe('********');
  });

  it('rejects unknown auth combinations', () => {
    expect(findVariant('mcp', 'oauth2')).toBeUndefined();
    expect(validateCredentials('mcp', 'oauth2', {})).toEqual([
      'Unknown service/auth combination: mcp/oauth2',
    ]);
  });
});

describe('service-registry — http service (CLE-T-81KHAF)', () => {
  it('인증 방식 네 가지를 등록하고 none 은 맨 뒤에 둔다', () => {
    expect(findService('http')?.authVariants.map((v) => v.authType)).toEqual([
      'api_key',
      'bearer_token',
      'basic',
      'none',
    ]);
  });

  it.each(['api_key', 'bearer_token', 'basic', 'none'])(
    '%s 는 선택 입력인 base_url · default_headers 를 함께 받는다',
    (authType) => {
      const fields = findVariant('http', authType)?.fields ?? [];
      const common = fields.filter((f) =>
        ['base_url', 'default_headers'].includes(f.key),
      );
      expect(common).toMatchObject([
        { key: 'base_url', type: 'string', required: false },
        { key: 'default_headers', type: 'record', required: false },
      ]);
    },
  );

  it('none 은 인증 값을 받지 않고 기본 헤더는 가리지 않는다', () => {
    expect(findVariant('http', 'none')?.fields.map((f) => f.key)).toEqual([
      'base_url',
      'default_headers',
    ]);
    expect(validateCredentials('http', 'none', {})).toEqual([]);
    expect(listSecretKeys('http', 'none')).toEqual([]);
    expect(listSecretKeys('http', 'bearer_token')).toEqual(['token']);
  });

  it('default_headers 가 객체가 아니면 거부한다', () => {
    for (const bad of ['{"A":', ['A']]) {
      expect(
        validateCredentials('http', 'none', { default_headers: bad }),
      ).toEqual(['default_headers must be an object']);
    }
  });
});

describe('service-registry — 자동 갱신 표시 (supportsTokenAutoRefresh)', () => {
  // 갱신 경로가 있는 서비스만 true 다. Google 은 refresh_token 을 받지만 갱신 경로가 없어 false 로 두고
  // 만료를 주의 필요에 드러낸다(CLE-T-81270P).
  it('cafe24 · makeshop 만 true 다', () => {
    expect(
      SERVICE_REGISTRY.filter((s) => s.supportsTokenAutoRefresh === true)
        .map((s) => s.type)
        .sort(),
    ).toEqual(['cafe24', 'makeshop']);
  });
});

describe('service-registry — makeshop service', () => {
  it('registers makeshop with a single oauth2 variant + makeshop oauthProvider', () => {
    const service = findService('makeshop');
    expect(service).toBeDefined();
    expect(service?.name).toBe('MakeShop');
    expect(service?.oauthProvider).toBe('makeshop');
    expect(service?.authVariants.map((v) => v.authType)).toEqual(['oauth2']);
  });

  it('supports background token auto-refresh (auth-code + refresh rotation)', () => {
    expect(findService('makeshop')?.supportsTokenAutoRefresh).toBe(true);
  });

  it('declares the oauth field set — NO app_type (confidential single form)', () => {
    const variant = findVariant('makeshop', 'oauth2');
    const keys = variant?.fields.map((f) => f.key).sort();
    expect(keys).toEqual([
      'access_token',
      'client_id',
      'client_secret',
      'expires_at',
      'refresh_token',
      'scopes',
      'shop_uid',
    ]);
    expect(keys).not.toContain('app_type');
  });

  it('marks client_secret / access_token / refresh_token as secrets (shop_uid is not)', () => {
    const secrets = listSecretKeys('makeshop', 'oauth2').sort();
    expect(secrets).toEqual(['access_token', 'client_secret', 'refresh_token']);
    expect(secrets).not.toContain('shop_uid');
  });

  it('requires shop_uid / client_id / client_secret / access_token / refresh_token / scopes / expires_at', () => {
    const errors = validateCredentials('makeshop', 'oauth2', {});
    expect(errors).toContain('shop_uid is required');
    expect(errors).toContain('client_id is required');
    expect(errors).toContain('client_secret is required');
    expect(errors).toContain('access_token is required');
    expect(errors).toContain('refresh_token is required');
    expect(errors).toContain('scopes is required');
    expect(errors).toContain('expires_at is required');
  });

  it('exposes <group>.read / <group>.write scope presets with NO requiresApproval flags', () => {
    const scopes = findService('makeshop')?.scopes ?? [];
    const values = scopes.map((s) => s.value);
    expect(values).toEqual(
      expect.arrayContaining([
        'store.read',
        'store.write',
        'product.read',
        'product.write',
        'order.read',
        'order.write',
        'member.read',
        'member.write',
        'board.read',
        'board.write',
        'benefit.read',
        'benefit.write',
      ]),
    );
    // makeshop has no restricted (partner-approval) scope tier.
    expect(scopes.some((s) => s.requiresApproval)).toBe(false);
  });
});

describe('service-registry — email secure 필드 (CLE-T-JDSC37)', () => {
  const secure = findVariant('email', 'smtp')?.fields.find(
    (f) => f.key === 'secure',
  );

  it('none 을 선택지로 남기고 기본값은 starttls 다', () => {
    expect(secure?.enum).toEqual(['none', 'starttls', 'tls']);
    expect(secure?.default).toBe('starttls');
  });

  it('none 의 평문 전송 위험을 설명으로 알린다', () => {
    expect(secure?.description).toContain('none');
    expect(secure?.description).toContain('평문');
  });
});

describe('httpDefaultHeaderErrors', () => {
  const errorsOf = (default_headers: unknown, serviceType = 'http') =>
    httpDefaultHeaderErrors(serviceType, { default_headers });

  it.each([
    ['문자열 값', { 'X-Tenant': 'acme', 'X-Empty': '' }],
    ['없음', undefined],
    ['null', null],
    // 객체가 아닌 값은 validateCredentials 가 거부한다.
    ['배열', ['a']],
    ['문자열', 'a'],
  ])('%s — 오류가 없다', (_label, value) => {
    expect(errorsOf(value)).toEqual([]);
  });

  it.each([
    ['숫자', { 'X-A': 1 }],
    ['중첩 객체', { 'X-A': { b: 'c' } }],
    ['null 값', { 'X-A': null }],
    ['CR/LF 가 든 값', { 'X-A': 'a\r\nX-Evil: 1' }],
    ['한글 값', { 'X-A': '가' }],
    ['빈칸이 든 이름', { 'X A': 'v' }],
    ['빈 이름', { '': 'v' }],
    ['fetch 가 거절하는 헤더', { 'Transfer-Encoding': 'chunked' }],
  ])('%s — 거부한다', (_label, value) => {
    expect(errorsOf(value)).toHaveLength(1);
  });

  it('걸린 헤더를 모두 적고 값은 싣지 않는다', () => {
    const errors = errorsOf({ 'X-Ok': 'v', 'X-A': 'secret\nvalue', 'X-B': 2 });
    expect(errors).toEqual([
      'default_headers."X-A" must be a string that can be sent as a header',
      'default_headers."X-B" must be a string that can be sent as a header',
    ]);
  });

  it('HTTP 가 아닌 통합은 보지 않는다', () => {
    expect(errorsOf({ 'X-A': 1 }, 'mcp')).toEqual([]);
  });
});
