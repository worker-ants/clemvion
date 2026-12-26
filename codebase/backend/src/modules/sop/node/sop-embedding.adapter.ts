import { Injectable } from '@nestjs/common';
import { SopQueryEmbedder } from '../tool/sop-query-embedder';

/**
 * runner 의 임베딩 포트. 고객 메시지를 임베딩한다([요청 건과 절차 진행](CLE-SOP-TURN-CASE)).
 * 설정 확인 · 시한 · 중단 · 실패 사유는 안내 문서 검색과 같아서 `SopQueryEmbedder` 의 것을 그대로 쓴다.
 */
@Injectable()
export class SopEmbeddingAdapter extends SopQueryEmbedder {}
