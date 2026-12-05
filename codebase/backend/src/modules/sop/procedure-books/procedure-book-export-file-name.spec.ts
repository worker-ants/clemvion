import { procedureBookExportFileName } from './procedure-book-export-file-name';

describe('procedureBookExportFileName — 내보내기 파일 이름 (CLE-SOP-BOOK-UI 「가져오기와 내보내기」)', () => {
  it('초안은 <이름>-draft.yaml, 승인 버전은 <이름>-v<번호>.yaml 이다', () => {
    expect(procedureBookExportFileName('CS 절차', 'draft')).toBe(
      'CS 절차-draft.yaml',
    );
    expect(procedureBookExportFileName('CS 절차', 12)).toBe('CS 절차-v12.yaml');
  });

  it('파일 이름에 쓸 수 없는 글자는 _ 로 바꾼다', () => {
    expect(procedureBookExportFileName('a/b\\c:d*e?f"g<h>i|j', 1)).toBe(
      'a_b_c_d_e_f_g_h_i_j-v1.yaml',
    );
  });

  it('제어 문자도 _ 로 바꾼다', () => {
    expect(procedureBookExportFileName('줄\n바꿈\t탭\u007f', 'draft')).toBe(
      '줄_바꿈_탭_-draft.yaml',
    );
  });

  it('한글 · 공백 · 점 · 괄호는 그대로 둔다', () => {
    expect(procedureBookExportFileName('반품 (v2.1) 절차', 3)).toBe(
      '반품 (v2.1) 절차-v3.yaml',
    );
  });
});
