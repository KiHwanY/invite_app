/**
 * 청첩장 모임 RSVP 저장소 (Google Apps Script 웹 앱)
 *
 * - 이 스크립트가 붙은 구글 시트의 '응답' 탭에 손님 응답을 쌓는다.
 * - GET  : 응답 명단을 돌려준다. ?id=<기기 id> 를 주면 그 사람 행에 mine:true 를 붙인다.
 * - POST : {id, n, s, p, m} 를 받아 같은 id 의 행을 덮어쓰거나 새로 추가한다.
 * - 기기 id 는 명단에 절대 내보내지 않는다(남의 응답을 덮어쓰지 못하게).
 *
 * 마감 시각은 Apps Script 프로젝트 시간대 기준이다. 프로젝트 설정에서 시간대를 (GMT+09:00) 서울로 맞춘다.
 */
const SHEET_NAME = '응답';
const DEADLINE = new Date(2026, 11, 19, 23, 59, 59); // 12월 19일 23:59:59 (월은 0부터 시작)
const MAX_PLUS = 3;
const HEAD = ['id', '이름', '상태', '동반', '한마디', '수정 시각'];
const STATUS = { yes: '갈게요', maybe: '고민 중', no: '못 가요' };

function doGet(e) {
  const id = String((e && e.parameter && e.parameter.id) || '');
  return out_({ ok: true, closed: isClosed_(), list: list_(id) });
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return out_({ ok: false, error: '잘못된 요청이에요' });
  }
  if (isClosed_()) return out_({ ok: false, closed: true, error: '응답이 마감됐어요' });

  const id = String(body.id || '');
  if (!/^[A-Za-z0-9-]{16,64}$/.test(id)) return out_({ ok: false, error: '잘못된 요청이에요' });
  const n = clean_(body.n, 12);
  if (!n) return out_({ ok: false, error: '이름을 알려주세요' });
  const s = String(body.s || '');
  if (!Object.prototype.hasOwnProperty.call(STATUS, s)) return out_({ ok: false, error: '참석 여부를 골라주세요' });
  const p = s === 'yes' ? Math.max(0, Math.min(MAX_PLUS, Math.floor(Number(body.p) || 0))) : 0;
  const m = clean_(body.m, 80);

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = sheet_();
    const idx = rows_().findIndex(r => r[0] === id);
    const row = [id, n, STATUS[s], p, m, new Date()];
    if (idx >= 0) sh.getRange(idx + 2, 1, 1, row.length).setValues([row]);
    else sh.appendRow(row);
  } finally {
    lock.releaseLock();
  }
  return out_({ ok: true, closed: false, list: list_(id) });
}

function isClosed_() {
  return new Date() > DEADLINE;
}

function sheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
    sh.appendRow(HEAD);
    sh.setFrozenRows(1);
  }
  return sh;
}

function rows_() {
  const sh = sheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, HEAD.length).getValues();
}

function list_(id) {
  const code = label => Object.keys(STATUS).find(k => STATUS[k] === label);
  return rows_()
    .filter(r => r[0] && r[1])
    .map(r => ({
      n: String(r[1]),
      s: code(String(r[2])) || 'maybe',
      p: Number(r[3]) || 0,
      m: String(r[4] || ''),
      mine: !!id && r[0] === id,
    }));
}

// 줄바꿈·제어문자 제거, 길이 제한, 시트 수식으로 해석되지 않게 앞에 ' 를 붙인다.
function clean_(v, max) {
  let s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
