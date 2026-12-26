import request from 'supertest';

/** 한 사용자가 한 워크스페이스에서 부르는 API. 모든 요청에 `Authorization` 과 `X-Workspace-Id` 를 붙인다. */
export interface WorkspaceApi {
  get(url: string): request.Test;
  post(url: string, body?: object): request.Test;
  patch(url: string, body: object): request.Test;
  delete(url: string): request.Test;
  /** 보내지 않은 POST. `field` · `attach` 로 폼을 채운다. */
  form(url: string): request.Test;
}

export function createWorkspaceApi(
  baseUrl: string,
  accessToken: string,
  workspaceId: string,
): WorkspaceApi {
  const authorize = (test: request.Test): request.Test =>
    test
      .set('Authorization', `Bearer ${accessToken}`)
      .set('X-Workspace-Id', workspaceId);
  return {
    get: (url) => authorize(request(baseUrl).get(url)),
    post: (url, body = {}) => authorize(request(baseUrl).post(url)).send(body),
    patch: (url, body) => authorize(request(baseUrl).patch(url)).send(body),
    delete: (url) => authorize(request(baseUrl).delete(url)),
    form: (url) => authorize(request(baseUrl).post(url)),
  };
}
