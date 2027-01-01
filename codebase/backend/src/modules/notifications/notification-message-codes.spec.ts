import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NOTIFICATION_MESSAGE_CODES } from './notification-message-codes';

// 화면과 함께 읽는 목록이다. 끼울 값의 이름은 `workspace-invitations.service.spec.ts` 가 대조한다.
describe('NOTIFICATION_MESSAGE_CODES', () => {
  it('문구 코드가 공유 픽스처와 같다', () => {
    const { codes } = JSON.parse(
      readFileSync(
        resolve(
          __dirname,
          '../../../../shared-fixtures/notifications/message-codes.json',
        ),
        'utf8',
      ),
    ) as { codes: Record<string, string[]> };

    expect(Object.values(NOTIFICATION_MESSAGE_CODES).sort()).toEqual(
      Object.keys(codes).sort(),
    );
  });
});
