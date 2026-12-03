// `chatChannel` 차단 5필드의 **사용자 노출 거부 메시지** 단일 진실.
//
// 왜 상수인가 — DRY 가 아니라 **등가성**이다. 이 5필드는 두 층에서 거부되고, 어느 층이
// 잡느냐는 **사용자가 보낸 값의 형태**로 갈린다:
//
//   - 비어있지 않은 값 → 전역 `CustomValidationPipe` 가 DTO 의 `@IsEmpty({ message })` 로 거부
//     (중첩 경로 `chatChannel.<field>` · 배열 `details` · `code: 'INVALID_FIELD'`)
//   - `null` / `''`    → `@IsEmpty()` 를 **통과**하고 `chat-channel-input-rules` 의 가드가 거부
//     (flat `<field>` · 단일 object `details`). 그 가드는 `#1319` 이후 `TriggersService` 의
//     private 메서드가 아니라 **module-level 함수**이고 서비스는 호출만 한다.
//
// 즉 **같은 필드를 같은 이유로** 거부하는데 표현 층만 다르다. 두 문면이 갈리면 사용자는
// 같은 거부에 두 가지 설명을 보게 된다 — 보낸 값이 `''` 였는지에 따라. 그 등가성을 상수로
// 고정한다. 그 등가성을 단언하는 테스트는 **두 층에 하나씩** 있다:
//   - 파이프 층: `dto/trigger-dto-validation.spec.ts` 의 `[등가성] 차단 5필드의 message 는
//     공유 상수에서 온다` — 비어있지 않은 값으로 파이프를 태운다.
//   - 서비스 층: `triggers.service.spec.ts` 의 `[A][등가성] … message 를 공유 상수로
//     낸다` — `update()` 를 태워 가드를 발동시킨다.
// 둘이 같은 상수를 가리키므로 등가성이 **전이적으로** 고정된다. 이 파일의 전용 spec
// (`chat-channel-rejection-messages.const.spec.ts`)은 메시지 상수가 얼어 있는지만 본다.
//
// 세 번째 소비처: 원시 `config` 가드(`trigger-config-internal-fields.ts`)가 이 배열로 `config.chatChannel.*`
// 거부 경로를 만든다. 그 가드는 원시 `config` 에 `setupChannel()` 이 돌지 않으므로 값 필드(`botToken` ·
// `inboundSigningPlaintext`)도 생성에서 막고, 메시지는 이 파일이 아니라 자기 안내 문구를 쓴다.
//
// SoT: `spec/5-system/15-chat-channel.md` R-CC-21 (PATCH 는 비밀을 쓰지 않는다) ·
//      §5.4.1 「토큰 변경 (rotation)」 행 (두-갈래 `details.field` 서술).
//
// 문면 규율: 사용자 노출 문자열이므로 `message` 는 사람이 읽을 짧은 설명이다
// (`spec/5-system/2-api-convention.md` §5.3). 기계가 읽는 사유는 `details[].code` 가 싣는다 —
// 현재는 generic `INVALID_FIELD` 이고, 세 거부 사유(내부 필드 금지 / PATCH 불변 /
// 최초 설정 한정)를 **구분하는** 도메인 특화 코드 신설은 별개 미결정 항목이다.
export const CHAT_CHANNEL_BLOCKED_FIELDS = [
  'botTokenRef',
  'inboundSigningRef',
  'inboundSigning',
  'botToken',
  'inboundSigningPlaintext',
] as const;

export type ChatChannelBlockedField =
  (typeof CHAT_CHANNEL_BLOCKED_FIELDS)[number];

// **필드 배열이 1차 SoT 다.** `Record<ChatChannelBlockedField, string>` 로 선언하면
// 컴파일러가 **양방향**을 본다 — 배열에 필드를 더하면 메시지 누락이 에러고, 메시지에만
// 더하면 그 키가 타입에 없어서 에러다. 종전 `satisfies` 판본은 편도(원소→key 유효성)만
// 검사해 메시지 객체에 필드가 늘어도 배열 누락을 못 잡았다.
//
// **얼린다.** export 한 전역 객체라 타입만 `Readonly` 로 두면 런타임 대입은 막지 못한다. 누가
// 메시지를 덮어쓰면 파이프 층(DTO 데코레이터가 모듈 로드 때 문자열을 복사한다)과 서비스 층이 다른
// 문면을 내서 위의 등가성이 조용히 깨진다. `Object.freeze` 가 런타임 대입을, `Readonly` 가 컴파일
// 타임 대입을 막는다. `freeze` 에 타입 인자를 적는 이유: 빼면 리터럴이 `freeze` 의 인자로 먼저
// 추론돼 초과 키 검사가 사라지고, 위에 적은 양방향 중 «메시지에만 더한 키» 쪽이 잡히지 않는다.
export const CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES: Readonly<
  Record<ChatChannelBlockedField, string>
> = Object.freeze<Record<ChatChannelBlockedField, string>>({
  // 내부 필드 — 외부 입력 자체가 금지 (생성·PATCH 양쪽)
  botTokenRef:
    'botTokenRef is an internal field and cannot be set by clients. To change the token, use POST /api/triggers/:id/chat-channel/rotate-bot-token.',
  inboundSigningRef:
    'inboundSigningRef is an internal field and cannot be set by clients.',
  inboundSigning:
    'inboundSigning is an internal field issued automatically during setupChannel. For provider-issued values (Slack signing secret / Discord public key), use inboundSigningPlaintext.',

  // 값 필드 — 생성에서는 받고 PATCH 에서만 금지
  botToken:
    'botToken cannot be changed with PATCH. To change the token, use POST /api/triggers/:id/chat-channel/rotate-bot-token.',
  inboundSigningPlaintext:
    'inboundSigningPlaintext cannot be changed with PATCH. To rotate it, delete the trigger and create it again (rotation is not defined in v1).',
});
