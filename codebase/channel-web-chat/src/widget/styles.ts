// 위젯 인라인 스타일 (iframe 내부 격리 — 호스트 CSS 영향 없음). 최소 v1 테마(색·위치는 boot config).
export const widgetStyles = `
.wc-root { font-family: system-ui, -apple-system, sans-serif; }
.wc-launcher { position: fixed; bottom: 16px; right: 16px; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
.wc-root[data-position="bottom-left"] .wc-launcher { right: auto; left: 16px; align-items: flex-start; }
.wc-launcher-suggestions { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.wc-bubble { background: #fff; border: 1px solid #e5e7eb; border-radius: 16px; padding: 8px 14px; font-size: 14px; cursor: pointer; box-shadow: 0 1px 4px rgba(0,0,0,.1); }
.wc-launcher-btn { position: relative; width: 56px; height: 56px; border: 0; border-radius: 50%; color: #fff; font-size: 24px; cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.2); }
.wc-unread { position: absolute; top: -2px; right: -2px; min-width: 18px; height: 18px; background: #ef4444; color: #fff; border-radius: 9px; font-size: 11px; line-height: 18px; padding: 0 4px; }
.wc-panel { position: fixed; bottom: 16px; right: 16px; width: 360px; max-width: calc(100vw - 32px); height: 540px; max-height: calc(100vh - 32px); display: flex; flex-direction: column; background: #fff; border-radius: 16px; box-shadow: 0 8px 32px rgba(0,0,0,.18); overflow: hidden; }
.wc-root[data-position="bottom-left"] .wc-panel { right: auto; left: 16px; }
.wc-panel-header { display: flex; align-items: center; justify-content: space-between; padding: 14px 16px; border-bottom: 1px solid #f0f0f0; }
.wc-panel-title { font-weight: 600; }
.wc-panel-actions { display: flex; align-items: center; gap: 6px; }
/* wc-panel-action: 헤더 세션 컨트롤(새 대화/대화 종료) 전용 — 퀵 액션(.wc-action, buttons 표면의
   click_button 발사)과는 별개 클래스/역할(서버 명령 아님, 로컬 세션 제어). 통합 금지. */
.wc-panel-action { border: 1px solid #e5e7eb; background: #fff; border-radius: 12px; padding: 4px 10px; font-size: 12px; color: #4b5563; cursor: pointer; white-space: nowrap; }
.wc-panel-action:hover { background: #f9fafb; }
.wc-panel-close { border: 0; background: none; font-size: 16px; cursor: pointer; }
/* 세션 컨트롤(새 대화/종료) 실행 전 가벼운 확인 바 (§3.1). */
.wc-confirm { display: flex; flex-direction: column; gap: 8px; background: #fff7ed; border: 1px solid #fed7aa; border-radius: 10px; padding: 10px 12px; font-size: 13px; color: #7c2d12; }
.wc-confirm-actions { display: flex; gap: 8px; }
.wc-confirm-yes { border: 0; border-radius: 8px; padding: 6px 12px; font-size: 13px; cursor: pointer; background: #dc2626; color: #fff; }
.wc-confirm-no { border: 1px solid #d1d5db; border-radius: 8px; padding: 6px 12px; font-size: 13px; cursor: pointer; background: #fff; color: #374151; }
.wc-panel-body { flex: 1; overflow-y: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; }
.wc-messages { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.wc-bubble-msg { max-width: 80%; padding: 8px 12px; border-radius: 12px; font-size: 14px; white-space: pre-wrap; word-break: break-word; }
.wc-assistant { align-self: flex-start; background: #f3f4f6; }
.wc-user { align-self: flex-end; background: #5B4FE9; color: #fff; }
.wc-quick-actions, .wc-suggestions { display: flex; flex-wrap: wrap; gap: 6px; }
.wc-action, .wc-suggestion { background: #fff; border: 1px solid #d1d5db; border-radius: 14px; padding: 6px 12px; font-size: 13px; cursor: pointer; }
.wc-form { display: flex; flex-direction: column; gap: 8px; }
.wc-form-row { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.wc-form-row input, .wc-form-row select, .wc-form-row textarea { padding: 6px 8px; border: 1px solid #d1d5db; border-radius: 8px; font: inherit; }
.wc-form-row input[type="checkbox"] { align-self: flex-start; width: 16px; height: 16px; margin: 0; }
.wc-form-title { margin: 0; font-size: 14px; font-weight: 600; }
.wc-form-description { margin: 0; font-size: 13px; color: #6b7280; }
.wc-form-submit:disabled { opacity: 0.5; cursor: default; }
.wc-form-submit, .wc-newchat { align-self: flex-start; background: #5B4FE9; color: #fff; border: 0; border-radius: 10px; padding: 8px 14px; cursor: pointer; }
.wc-error { color: #b91c1c; font-size: 13px; }
.wc-form-row [aria-invalid="true"] { border-color: #b91c1c; }
.wc-form-error { color: #b91c1c; font-size: 12px; margin: 0; }
/* SOP 확인 카드(CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」) — 마지막 응답 아래, 카드마다 하나. */
.wc-sop-card { display: flex; flex-direction: column; gap: 6px; border: 1px solid #e5e7eb; border-radius: 12px; padding: 10px 12px; background: #fff; font-size: 13px; }
.wc-sop-card-title { margin: 0; font-weight: 600; font-size: 14px; }
.wc-sop-card-summary { margin: 0; color: #374151; white-space: pre-wrap; word-break: break-word; }
.wc-sop-values { border-collapse: collapse; width: 100%; }
.wc-sop-values th, .wc-sop-values td { border-top: 1px solid #f0f0f0; padding: 5px 4px; text-align: left; vertical-align: top; word-break: break-word; }
.wc-sop-values th { width: 35%; font-weight: 500; color: #6b7280; }
.wc-sop-value { white-space: pre-wrap; }
.wc-sop-badge { display: inline-block; margin-left: 6px; padding: 0 6px; border-radius: 8px; font-size: 11px; line-height: 18px; background: #ede9fe; color: #5B4FE9; }
.wc-sop-badge[data-kind="check"] { background: #fef3c7; color: #92400e; }
.wc-sop-input { width: 100%; box-sizing: border-box; padding: 4px 6px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 13px; }
.wc-sop-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.wc-sop-primary, .wc-sop-secondary { border-radius: 10px; padding: 6px 12px; font-size: 13px; cursor: pointer; }
.wc-sop-primary { background: #5B4FE9; color: #fff; border: 0; }
.wc-sop-secondary { background: #fff; color: #374151; border: 1px solid #d1d5db; }
.wc-sop-primary:disabled, .wc-sop-secondary:disabled { opacity: .5; cursor: default; }
.wc-ended { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; font-size: 14px; }
.wc-composer { display: flex; gap: 8px; padding: 10px 12px; border-top: 1px solid #f0f0f0; }
.wc-composer-input { flex: 1; border: 1px solid #d1d5db; border-radius: 18px; padding: 8px 14px; font-size: 14px; }
.wc-composer-send { width: 36px; height: 36px; border: 0; border-radius: 50%; background: #5B4FE9; color: #fff; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
/* idle/비활성(빈 입력·buttons/form) — 흐린 반투명 대신 중립 회색으로 '고장난 듯' 보이지 않게. */
.wc-composer-send:disabled { background: #c7cad1; cursor: default; }
/* AI 응답 중(booting/streaming) — 브랜드 컬러 유지 + 스피너로 '응답 중' 표시. */
.wc-composer-send[aria-busy="true"]:disabled { background: #5B4FE9; }
.wc-composer-spinner { display: inline-block; width: 16px; height: 16px; border: 2px solid rgba(255,255,255,.45); border-top-color: #fff; border-radius: 50%; animation: wc-spin .7s linear infinite; }
@keyframes wc-spin { to { transform: rotate(360deg); } }
.wc-disclaimer { padding: 6px 12px; font-size: 11px; color: #9ca3af; text-align: center; }
.wc-presentations { display: flex; flex-direction: column; gap: 8px; margin-top: 6px; }
.wc-pres-buttons { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.wc-pres-button { background: #fff; border: 1px solid #d1d5db; border-radius: 12px; padding: 5px 11px; font-size: 13px; cursor: pointer; text-decoration: none; color: inherit; }
.wc-pres-button[data-style="primary"] { background: #5B4FE9; color: #fff; border-color: #5B4FE9; }
.wc-pres-button[data-style="danger"] { background: #e64980; color: #fff; border-color: #e64980; }
.wc-carousel { border: 1px solid #e5e7eb; border-radius: 12px; padding: 10px; background: #fff; }
.wc-carousel-img { width: 100%; max-height: 140px; object-fit: cover; border-radius: 8px; }
.wc-carousel-title { font-weight: 600; font-size: 14px; margin-top: 6px; }
.wc-carousel-desc { font-size: 13px; color: #4b5563; margin-top: 2px; }
.wc-carousel-nav { display: flex; align-items: center; justify-content: space-between; margin-top: 8px; }
.wc-carousel-prev, .wc-carousel-next { border: 1px solid #d1d5db; background: #fff; border-radius: 8px; width: 28px; height: 28px; cursor: pointer; }
.wc-carousel-prev:disabled, .wc-carousel-next:disabled { opacity: .4; cursor: default; }
.wc-carousel-count { font-size: 12px; color: #6b7280; }
.wc-table-wrap { overflow-x: auto; }
.wc-table { border-collapse: collapse; font-size: 13px; width: 100%; }
.wc-table th, .wc-table td { border: 1px solid #e5e7eb; padding: 5px 8px; text-align: left; }
.wc-table th { background: #f9fafb; font-weight: 600; }
.wc-table-truncated, .wc-carousel-truncated { font-size: 11px; color: #9ca3af; margin-top: 4px; }
.wc-chart-title { font-size: 13px; font-weight: 600; margin-bottom: 4px; }
.wc-chart-svg { width: 100%; max-width: 280px; height: auto; }
.wc-chart-tick { font-size: 7px; fill: #6b7280; }
.wc-chart-axis { stroke: #d1d5db; stroke-width: 1; }
.wc-chart-axis-label { font-size: 8px; fill: #4b5563; font-weight: 600; }
.wc-chart-pie-wrap { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wc-chart-pie-wrap .wc-chart-svg { max-width: 140px; }
.wc-chart-legend { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; font-size: 12px; color: #4b5563; }
.wc-chart-legend li { display: flex; align-items: center; gap: 5px; }
.wc-legend-swatch { width: 10px; height: 10px; border-radius: 2px; display: inline-block; flex: 0 0 auto; }
.wc-template-body { font-size: 14px; white-space: pre-wrap; word-break: break-word; }
.wc-template-body[data-rich] { white-space: normal; }
.wc-template-body[data-rich] p { margin: 0 0 6px; }
.wc-template-body[data-rich] ul, .wc-template-body[data-rich] ol { margin: 0 0 6px; padding-left: 18px; }
.wc-template-body[data-rich] a { color: #5B4FE9; }
.wc-template-body[data-rich] code { background: #f3f4f6; padding: 1px 4px; border-radius: 4px; font-size: 12px; }
.wc-template-body[data-rich] table { border-collapse: collapse; font-size: 13px; }
.wc-template-body[data-rich] th, .wc-template-body[data-rich] td { border: 1px solid #e5e7eb; padding: 4px 7px; }
`;
