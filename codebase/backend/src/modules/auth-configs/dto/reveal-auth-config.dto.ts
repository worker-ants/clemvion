import { PasswordRecheckDto } from '../../auth/dto/password-recheck.dto';

// 근거: [외부 호출 인증 설정 — 마스킹과 평문 보기 「평문 보기 흐름」](CLE-TRIG-AUTHCFG-REVEAL#평문-보기-흐름), NERV Task CLE-T-GJ974X · CLE-T-F7PY0T.
// 재확인 라우트 공용 DTO 를 상속해 비밀번호 길이 규칙(8~128자)과 `password-recheck-throttle.spec.ts` 의 열거를 맞춘다.
/**
 * 인증 설정 평문 보기(reveal) 요청. 평문 자격 증명을 보는 민감 동작이라 현재 로그인 사용자의 비밀번호를 다시 확인한다.
 */
export class RevealAuthConfigDto extends PasswordRecheckDto {}
