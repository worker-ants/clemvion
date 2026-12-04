import { ApiProperty } from '@nestjs/swagger';

// 근거: [웹채팅 보안 「임베드 검증」](CLE-WEBCHAT-SECURITY-ORIGIN#임베드-검증)
/**
 * 공개 위젯 임베드 soft 검증용 설정 — 위젯이 부팅 시 GET 으로 조회(캐시 가능).
 */
export class EmbedConfigDto {
  /** 워크스페이스 임베드 allowlist(호스트 origin 목록). 비어 있으면 제한 없음(allow-all). */
  @ApiProperty({
    description:
      '워크스페이스 임베드 allowlist(호스트 origin 목록). 비어 있으면 제한 없음(allow-all).',
    type: 'array',
    items: { type: 'string' },
    example: ['https://shop.example.com', 'https://app.example.com'],
  })
  allowlist: string[];

  /** soft 차단 활성 여부 — allowlist 가 1개 이상일 때 true. enforce=true + 호스트 origin 불일치 시 위젯이 렌더/시작 거부. */
  @ApiProperty({
    description:
      'soft 차단 활성 여부 — allowlist 가 1개 이상일 때 true. 위젯은 enforce=true 이고 호스트 origin 이 allowlist 에 없으면 렌더/시작을 거부한다.',
    example: true,
  })
  enforce: boolean;

  // 근거: [웹채팅 고객 식별 「부팅과 차단」](CLE-WEBCHAT-IDENTITY#부팅과-차단) REQ-WCIDENT-032 · REQ-WCSEC-012
  /** 고객 식별 모드가 `required` 인 웹채팅 인스턴스만 true. 없는 경로 · 조회 오류 · 인증 웹훅은 false. */
  @ApiProperty({
    description:
      '고객 식별 모드가 `required` 인 웹채팅 인스턴스만 true 다. 위젯은 true 인데 부팅 설정에 `identity` 가 없으면 런처를 그리지 않고 `blocked` 가 된다. 없는 경로 · 조회 오류 · 인증 웹훅은 false 로 똑같이 답한다.',
    example: false,
  })
  identityRequired: boolean;
}
