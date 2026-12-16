/**
 * 청첩장 모임 RSVP 저장소 (Google Apps Script 웹 앱) - 여러 모임 지원
 *
 * 시트 구성
 * - '모임' 탭: 모임 한 줄 = 초대장 하나. 주최자가 직접 채운다. 링크는 index.html?e=<id>
 * - '응답' 탭: 손님 응답. (카카오 계정, 모임) 마다 한 줄이고, 다시 응답하면 그 줄이 바뀐다.
 *   카카오 로그인 전 응답(카카오 칸이 빈 줄)은 기기 id 로 찾는다.
 *
 * API
 * - GET  ?e=<모임 id>&id=<기기 id> : 모임 정보, 마감 여부, 그 모임의 응답 명단. 내 응답(이 기기의 응답)에는 mine:true.
 * - POST {action:'view', e, id, t} : GET 과 같은데, 로그인 토큰 t 가 맞으면 그 카카오 계정의 응답을 mine 으로 표시한다.
 *   (한 기기에서 카카오 계정을 바꿔 응답한 경우를 가르기 위해서. 토큰은 주소에 남지 않게 본문으로 보낸다)
 * - POST {action:'kakao', code, redirect, answer?} : 카카오 로그인 코드로 카카오 계정을 확인하고 서명한 로그인 토큰 t 를 준다.
 *   answer({e, id, n, s, m})를 같이 보내면 로그인한 계정으로 바로 저장하고 결과를 saved 에 담는다(왕복 한 번 줄이기).
 * - POST {e, id, t, n, s, m}       : 응답 저장(덮어쓰기). 로그인 토큰 t 가 있어야 한다. 저장 후 GET 과 같은 형태로 돌려준다.
 *   n 은 손님이 적은 이름(가명 가능)이다. 명단에는 이 이름과 카카오 프로필 사진(p)이 나가고, 카카오 이름은 주최자 전용 응답 보기에만 나간다.
 * 주최자 전용 (비밀번호 key 필요, 주최자 페이지 /admin 과 초대장의 배지 5번 탭 수정 화면에서 쓴다)
 * - POST {action:'unlock', key}                  : 비밀번호 확인.
 * - POST {action:'list', key}                    : 모든 모임과 응답 수(갈게요·고민 중·못 가요).
 * - POST {action:'create', key, event:{...}}     : 새 모임. id 는 8자리 무작위로 정하고, 갱신된 목록을 돌려준다.
 * - POST {action:'edit', e, key, id, event:{...}, list?} : 모임 정보 수정. 저장 후 GET 과 같은 형태로 돌려준다.
 *   list:true 면 주최자 페이지용 모임 목록(events)도 같이 준다.
 * - POST {action:'place', key, q}                : 카카오 장소 검색. 가게 이름으로 주소와 카카오맵 링크를 찾는다.
 * - POST {action:'responses', key, e}           : 그 모임의 응답과 카카오 이름·프로필 사진(주최자만 본다). 줄마다 지울 때 쓰는 rid 가 있다.
 * - POST {action:'delResponse', key, e, rid}    : 응답 한 줄 지우기. 남은 응답(responses)과 모임 목록(events)을 돌려준다.
 * - POST {action:'hide', key, e, hidden}        : 주최자 목록에서 모임 숨기기/다시 보이기 (손님 링크는 그대로 열린다).
 *   숨긴 모임 id 는 시트가 아니라 스크립트 속성 HIDDEN_EVENTS 에 둔다 (시트 열을 늘리지 않으려고).
 * - POST {action:'delEvent', key, e}             : 모임과 그 모임의 응답을 시트에서 모두 지운다. 보낸 링크는 더 이상 열리지 않는다.
 * - 기기 id 와 다른 모임의 정보는 절대 내보내지 않는다.
 *
 * 주최자 비밀번호: 프로젝트 설정 > 스크립트 속성에 EDIT_KEY 를 8자 이상으로 넣는다.
 * 없으면 화면에서 수정할 수 없다(시트에서 직접 고치면 된다). 15분 안에 10번 틀리면 15분 동안 잠근다.
 *
 * 장소 검색·카카오 로그인: 스크립트 속성에 KAKAO_REST_KEY(카카오 개발자 REST API 키)를 넣는다. 키는 브라우저로 내보내지 않는다.
 * 카카오 로그인에서 Client Secret 을 켰다면 KAKAO_CLIENT_SECRET 에 넣는다. 로그인 토큰 서명 키 SIGN_KEY 는 처음 쓸 때 자동으로 만든다.
 * 동반 인원은 쓰지 않는다. 기존 시트와 칸이 어긋나지 않도록 '동반 최대', '동반' 열은 남겨두고 0 으로 채운다.
 *
 * 시간은 Apps Script 프로젝트 시간대(appsscript.json: Asia/Seoul) 기준이다.
 * 처음 한 번 편집기에서 setup 을 실행하면 두 탭과 예시 모임 한 줄이 만들어진다.
 * 이미 쓰던 시트라면 setup 이 빠진 머리글(카카오 id, 카카오 이름)만 채운다.
 *
 * 속도: 시트 읽기는 CacheService 에 5분 동안 담아 두고, 이 스크립트가 시트를 바꾸면 바로 지운다.
 * 응답이 많아 한 칸(100KB)을 넘으면 여러 칸에 나눠 담는다 (putRows_).
 * 시트를 손으로 고치면 onEdit 이 캐시를 지운다. (그래도 옛 값이 보이면 편집기에서 clearCache 실행)
 */
const EVENT_SHEET = '모임';
const RESP_SHEET = '응답';
const EVENT_HEAD = ['id', '주최자', '제목', '일시', '장소', '주소', '지도 링크', '응답 마감', '안내 문구', '동반 최대'];
const RESP_HEAD = ['기기 id', '모임 id', '이름', '상태', '동반', '한마디', '수정 시각', '카카오 id', '카카오 이름', '카카오 사진'];
const STATUS = { yes: '갈게요', maybe: '고민 중', no: '못 가요' };
const DEADLINE_DAYS_BEFORE = 7; // '응답 마감'을 비워두면 모임 7일 전 밤 11:59 까지
const ADMIN_ACTIONS = ['unlock', 'list', 'create', 'edit', 'place', 'responses', 'delResponse', 'hide', 'delEvent'];
const LOGIN_DAYS = 180; // 로그인 토큰 유효 기간
const ID_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789'; // 헷갈리는 l, o, 0, 1 은 뺀다
const CACHE_SEC = 300; // 시트 읽기 캐시 유지 시간(초)

function setup() {
  const ev = sheet_(EVENT_SHEET, EVENT_HEAD);
  fixHead_(ev, EVENT_HEAD);
  fixHead_(sheet_(RESP_SHEET, RESP_HEAD), RESP_HEAD);
  if (ev.getLastRow() < 2) {
    ev.appendRow([
      'sample',
      '민준 & 서연',
      '우리 결혼해요!\n청첩장 모임',
      new Date(2026, 11, 26, 18, 30),
      '성수동 소반',
      '서울 성동구 연무장길 00, 2층',
      '',
      '',
      '청첩장은 직접 건네고 싶어서 작은 자리를 마련했어요.\n식당 예약 때문에 응답 마감일까지 참석 여부만 알려주세요.',
      2,
    ]);
  }
  dropCache_();
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  const ev = event_(String(p.e || ''));
  if (!ev) return out_({ ok: false, error: '모임을 찾을 수 없어요. 받은 링크를 다시 확인해 주세요' });
  return out_(view_(ev, String(p.id || '')));
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return out_({ ok: false, error: '잘못된 요청이에요' });
  }
  if (body.action === 'view') {
    const ev = event_(String(body.e || ''));
    if (!ev) return out_({ ok: false, error: '모임을 찾을 수 없어요. 받은 링크를 다시 확인해 주세요' });
    const who = verifyToken_(body.t);
    return out_(view_(ev, String(body.id || ''), who ? who.k : ''));
  }
  if (body.action === 'kakao') {
    const r = kakaoLogin_(body.code, body.redirect);
    if (r.ok && body.answer && typeof body.answer === 'object') r.saved = saveAnswer_(body.answer, r.who);
    delete r.who;
    return out_(r);
  }

  // 주최자 전용 요청: 비밀번호가 맞을 때만 처리한다.
  if (ADMIN_ACTIONS.indexOf(body.action) >= 0) {
    const denied = checkKey_(body.key);
    if (denied) return out_({ ok: false, auth: false, error: denied });
    if (body.action === 'unlock') return out_({ ok: true });
    if (body.action === 'list') return out_({ ok: true, events: listEvents_() });
    if (body.action === 'create') return out_(createEvent_(body.event));
    if (body.action === 'place') return out_(searchPlace_(body.q));
    if (body.action === 'responses') return out_(listResponses_(String(body.e || '')));
    if (body.action === 'delResponse') return out_(deleteResponse_(String(body.e || ''), String(body.rid || '')));
    if (body.action === 'hide') return out_(hideEvent_(String(body.e || ''), body.hidden !== false));
    if (body.action === 'delEvent') return out_(deleteEvent_(String(body.e || '')));
    const target = event_(String(body.e || ''));
    if (!target) return out_({ ok: false, error: '모임을 찾을 수 없어요' });
    const who = verifyToken_(body.t);
    const r = editEvent_(target, body.event, String(body.id || ''), who ? who.k : '');
    if (r.ok && body.list) r.events = listEvents_();
    return out_(r);
  }

  return out_(saveAnswer_(body, null));
}

// 손님 응답 저장. who 를 주면(방금 카카오 로그인한 계정) 토큰 검사 대신 그 계정으로 저장한다.
function saveAnswer_(body, who) {
  const ev = event_(String(body.e || ''));
  if (!ev) return { ok: false, error: '모임을 찾을 수 없어요. 받은 링크를 다시 확인해 주세요' };
  if (new Date() > ev.deadline) return { ok: false, closed: true, error: '응답이 마감됐어요' };

  const id = String(body.id || '');
  if (!/^[A-Za-z0-9-]{16,64}$/.test(id)) return { ok: false, error: '잘못된 요청이에요' };
  const n = clean_(body.n, 12);
  if (!n) return { ok: false, error: '이름을 알려주세요' };
  const s = String(body.s || '');
  if (!Object.prototype.hasOwnProperty.call(STATUS, s)) return { ok: false, error: '참석 여부를 골라주세요' };
  const m = clean_(body.m, 80);
  who = who || verifyToken_(body.t);
  if (!who) return { ok: false, login: true, error: '카카오 로그인이 필요해요' };

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = sheet_(RESP_SHEET, RESP_HEAD);
    const rows = rows_(sh, RESP_HEAD.length);
    // 같은 카카오 계정의 응답이 있으면 그 줄, 없으면 이 기기의 로그인 전 응답 줄을 바꾼다.
    let idx = rows.findIndex(r => String(r[1]) === ev.id && String(r[7]) === who.k);
    if (idx < 0) idx = rows.findIndex(r => String(r[1]) === ev.id && r[0] === id && !r[7]);
    // 카카오 사진: 이번 로그인 토큰에 있으면 그것, 없으면(사진 기능 전에 로그인한 토큰) 그 줄의 사진을 그대로 둔다.
    const photo = who.p || (idx >= 0 ? photo_(rows[idx][9]) : '');
    const row = [id, ev.id, n, STATUS[s], 0, m, new Date(), who.k, clean_(who.n, 30), photo];
    if (idx >= 0) sh.getRange(idx + 2, 1, 1, row.length).setValues([row]);
    else sh.appendRow(row);
    // 속도: 시트를 다시 읽지 않는다. 잠금 안에서 방금 읽은 줄에 저장한 줄을 반영하면 지금 시트와 같으므로,
    // 그 값으로 명단을 만들고 캐시도 그 값으로 바꿔 둔다 (모임 탭 캐시는 그대로).
    // 시트는 앞의 ' (글자로 표시)를 읽을 때 떼므로 똑같이 뗀다 (clean_ 이 수식 방지로 붙인 것).
    const asRead = row.map(v => (typeof v === 'string' && v.charAt(0) === "'" ? v.slice(1) : v));
    if (idx >= 0) rows[idx] = asRead;
    else rows.push(asRead);
    putRows_(RESP_SHEET, rows);
    return view_(ev, id, who.k, rows);
  } finally {
    lock.releaseLock();
  }
}

// 카카오 로그인: 인가 코드를 토큰으로 바꾸고 카카오 계정 번호와 프로필 이름을 확인한 뒤, 서명한 로그인 토큰을 준다.
// 카카오 액세스 토큰은 저장하지 않는다.
function kakaoLogin_(code, redirect) {
  code = String(code || '').slice(0, 512);
  redirect = String(redirect || '');
  if (!code || !/^https?:\/\/[^\s?#]{1,180}\/$/.test(redirect)) return { ok: false, error: '잘못된 요청이에요' };
  const props = PropertiesService.getScriptProperties();
  const rest = props.getProperty('KAKAO_REST_KEY') || '';
  if (!rest) return { ok: false, error: '카카오 로그인이 아직 준비되지 않았어요. 주최자에게 알려 주세요' };
  const payload = { grant_type: 'authorization_code', client_id: rest, redirect_uri: redirect, code: code };
  const secret = props.getProperty('KAKAO_CLIENT_SECRET');
  if (secret) payload.client_secret = secret;
  const tr = UrlFetchApp.fetch('https://kauth.kakao.com/oauth/token', { method: 'post', payload: payload, muteHttpExceptions: true });
  let tok = {};
  try { tok = JSON.parse(tr.getContentText()); } catch (err) {}
  if (tr.getResponseCode() !== 200 || !tok.access_token) {
    return { ok: false, error: '카카오 로그인을 마치지 못했어요. 다시 시도해 주세요', detail: String(tok.error_code || tok.error || tr.getResponseCode()) };
  }
  const ur = UrlFetchApp.fetch('https://kapi.kakao.com/v2/user/me', { headers: { Authorization: 'Bearer ' + tok.access_token }, muteHttpExceptions: true });
  let me = {};
  try { me = JSON.parse(ur.getContentText()); } catch (err) {}
  const k = me.id == null ? '' : String(me.id);
  if (ur.getResponseCode() !== 200 || !k) return { ok: false, error: '카카오 계정 정보를 받지 못했어요. 다시 시도해 주세요' };
  const acc = me.kakao_account || {};
  const nick = String((acc.profile && acc.profile.nickname) || (me.properties && me.properties.nickname) || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 30);
  if (!nick) return { ok: false, error: '카카오 이름 제공에 동의해야 응답할 수 있어요' };
  // 프로필 사진(작은 썸네일). 기본 이미지면 쓰지 않는다 → 화면은 이름 첫 글자 아바타.
  const prof = acc.profile || {};
  const photo = prof.is_default_image ? '' : photo_(prof.thumbnail_image_url || (me.properties && me.properties.thumbnail_image) || '');
  // who 는 같은 요청 안에서 응답 저장에만 쓰고 doPost 가 지운다 (밖으로 내보내지 않는다).
  return { ok: true, token: signToken_({ k: k, n: nick, p: photo, x: Date.now() + LOGIN_DAYS * 864e5 }), name: nick, photo: photo, who: { k: k, n: nick, p: photo } };
}

// 로그인 토큰: base64(JSON).HMAC-SHA256. 서명 키는 스크립트 속성 SIGN_KEY (없으면 만든다).
function signKey_() {
  const props = PropertiesService.getScriptProperties();
  let k = props.getProperty('SIGN_KEY');
  if (!k) {
    k = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('SIGN_KEY', k);
  }
  return k;
}
function signToken_(o) {
  const body = Utilities.base64EncodeWebSafe(JSON.stringify(o), Utilities.Charset.UTF_8);
  return body + '.' + Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, signKey_()));
}
function verifyToken_(t) {
  t = String(t || '');
  const i = t.lastIndexOf('.');
  if (i < 1 || t.length > 2000) return null;
  const body = t.slice(0, i);
  if (Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, signKey_())) !== t.slice(i + 1)) return null;
  try {
    const o = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(body)).getDataAsString());
    return o && o.k && o.n && o.x > Date.now() ? { k: String(o.k), n: String(o.n), p: photo_(o.p) } : null;
  } catch (err) {
    return null;
  }
}

// 주최자 전용: 그 모임의 응답과 카카오 이름. 최근에 바뀐 것부터.
function listResponses_(eid) {
  const code = label => Object.keys(STATUS).find(k => STATUS[k] === label);
  const rows = data_(RESP_SHEET, RESP_HEAD)
    .filter(r => r[0] && String(r[1]) === eid && r[2])
    .map(r => ({
      n: String(r[2]),
      s: code(String(r[3])) || 'maybe',
      m: String(r[5] || ''),
      t: toDate_(r[6]) ? toDate_(r[6]).toISOString() : '',
      kn: String(r[8] || ''),
      p: photo_(r[9]),
      rid: rowId_(r),
    }));
  rows.sort((a, b) => (b.t > a.t ? 1 : b.t < a.t ? -1 : 0));
  return { ok: true, responses: rows };
}

// 머리글 줄이 head 와 다르면(예전 시트에 새 열이 빠진 경우) head 로 맞춘다. setup 에서만 부른다.
function fixHead_(sh, head) {
  const cur = sh.getRange(1, 1, 1, head.length).getValues()[0];
  if (head.some((h, i) => cur[i] !== h)) sh.getRange(1, 1, 1, head.length).setValues([head]);
}

// 주최자 비밀번호 확인. 통과하면 null, 아니면 화면에 보여줄 문구.
function checkKey_(key) {
  const want = PropertiesService.getScriptProperties().getProperty('EDIT_KEY') || '';
  if (want.length < 8) return '수정 기능이 꺼져 있어요. 스크립트 속성에 EDIT_KEY 를 8자 이상으로 넣어 주세요';
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('edit-fails') || 0);
  if (fails >= 10) return '여러 번 틀려서 잠겼어요. 15분 뒤에 다시 시도해 주세요';
  const got = String(key == null ? '' : key);
  let diff = got.length ^ want.length;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i % (got.length || 1));
  if (diff === 0) return null;
  cache.put('edit-fails', String(fails + 1), 15 * 60);
  return '비밀번호가 맞지 않아요';
}

// 화면에서 보낸 모임 값을 검사해서 '모임' 탭 한 줄로 만든다. 문제가 있으면 { error } 를 돌려준다.
function eventRow_(eid, raw) {
  raw = raw && typeof raw === 'object' ? raw : {};
  if (!clean_(raw.title, 60)) return { error: '제목을 적어 주세요' };
  const when = new Date(String(raw.when || ''));
  if (isNaN(when.getTime())) return { error: '일시를 확인해 주세요' };
  let deadline = '';
  const dl = String(raw.deadline || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dl) deadline = new Date(Number(dl[1]), Number(dl[2]) - 1, Number(dl[3]));
  else if (raw.deadline) return { error: '응답 마감 날짜를 확인해 주세요' };
  if (deadline && deadline > when) return { error: '응답 마감은 모임 날짜보다 늦을 수 없어요' };
  const map = String(raw.map || '').trim();
  if (map && !/^https:\/\//.test(map)) return { error: '지도 링크는 https:// 로 시작해야 해요' };
  return { row: [
    eid,
    clean_(raw.host, 30),
    cleanText_(raw.title, 60),
    when,
    clean_(raw.place, 40),
    clean_(raw.address, 80),
    clean_(map, 300),
    deadline,
    cleanText_(raw.note, 500),
    0, // 동반 최대: 쓰지 않음
  ] };
}

// 모임 한 줄을 화면에서 보낸 값으로 바꾼다. id 는 바꾸지 않는다.
// 응답 줄을 가리키는 값: 기기 id + 카카오 id. (카카오 계정, 모임) 마다, 로그인 전 응답은 (기기, 모임) 마다 한 줄이라 모임 안에서 겹치지 않는다.
function rowId_(r) {
  return String(r[0]) + '|' + String(r[7] || '');
}

// 시트에서 drop(r) 이 true 인 줄을 지운다. 이어진 줄은 한 번에 지우고, 아래쪽부터 지워서 줄 번호가 밀리지 않게 한다.
// 시트는 고정되지 않은 줄을 모두 지울 수 없어서(머리글만 남는 경우) 그때는 값만 비운다.
function deleteRows_(sh, rows, drop) {
  if (rows.length && rows.every(drop)) {
    sh.getRange(2, 1, rows.length, rows[0].length).clearContent();
    return rows.length;
  }
  let n = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!drop(rows[i])) continue;
    let j = i;
    while (j > 0 && drop(rows[j - 1])) j--;
    sh.deleteRows(j + 2, i - j + 1);
    n += i - j + 1;
    i = j;
  }
  return n;
}

function deleteResponse_(eid, rid) {
  if (!event_(eid)) return { ok: false, error: '모임을 찾을 수 없어요' };
  if (!rid) return { ok: false, error: '잘못된 요청이에요' };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = sheet_(RESP_SHEET, RESP_HEAD);
    const n = deleteRows_(sh, rows_(sh, RESP_HEAD.length), r => String(r[1]) === eid && rowId_(r) === rid);
    if (!n) return { ok: false, error: '이미 지워진 응답이에요' };
    dropCache_();
  } finally {
    lock.releaseLock();
  }
  return Object.assign(listResponses_(eid), { events: listEvents_() });
}

// 숨긴 모임 id 목록 (스크립트 속성 HIDDEN_EVENTS, JSON 배열)
function hiddenIds_() {
  try {
    const v = JSON.parse(PropertiesService.getScriptProperties().getProperty('HIDDEN_EVENTS') || '[]');
    return Array.isArray(v) ? v.map(String) : [];
  } catch (err) {
    return [];
  }
}
function setHidden_(ids) {
  PropertiesService.getScriptProperties().setProperty('HIDDEN_EVENTS', JSON.stringify(ids));
}

function hideEvent_(eid, hidden) {
  if (!event_(eid)) return { ok: false, error: '모임을 찾을 수 없어요' };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ids = hiddenIds_().filter(id => id !== eid);
    if (hidden) ids.push(eid);
    setHidden_(ids);
  } finally {
    lock.releaseLock();
  }
  return { ok: true, events: listEvents_() };
}

function deleteEvent_(eid) {
  if (!event_(eid)) return { ok: false, error: '모임을 찾을 수 없어요' };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  let removed = 0;
  try {
    const rsh = sheet_(RESP_SHEET, RESP_HEAD);
    removed = deleteRows_(rsh, rows_(rsh, RESP_HEAD.length), r => String(r[1]) === eid);
    const esh = sheet_(EVENT_SHEET, EVENT_HEAD);
    deleteRows_(esh, rows_(esh, EVENT_HEAD.length), r => String(r[0]).trim() === eid);
    setHidden_(hiddenIds_().filter(id => id !== eid));
    dropCache_();
  } finally {
    lock.releaseLock();
  }
  return { ok: true, removed: removed, events: listEvents_() };
}

function editEvent_(ev, raw, id, k) {
  const made = eventRow_(ev.id, raw);
  if (made.error) return { ok: false, error: made.error };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = sheet_(EVENT_SHEET, EVENT_HEAD);
    const idx = rows_(sh, EVENT_HEAD.length).findIndex(r => String(r[0]).trim() === ev.id);
    if (idx < 0) return { ok: false, error: '모임을 찾을 수 없어요' };
    sh.getRange(idx + 2, 1, 1, made.row.length).setValues([made.row]);
    dropCache_();
  } finally {
    lock.releaseLock();
  }
  return view_(event_(ev.id), /^[A-Za-z0-9-]{16,64}$/.test(id) ? id : '', k);
}

// 새 모임을 만든다. id 는 추측하기 어려운 8자리 무작위 값으로 정한다(링크만 아는 사람이 들어오게).
function createEvent_(raw) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = sheet_(EVENT_SHEET, EVENT_HEAD);
    const taken = rows_(sh, 1).map(r => String(r[0]).trim());
    let eid;
    do {
      eid = Array.from({ length: 8 }, () => ID_CHARS.charAt(Math.floor(Math.random() * ID_CHARS.length))).join('');
    } while (taken.indexOf(eid) >= 0);
    const made = eventRow_(eid, raw);
    if (made.error) return { ok: false, error: made.error };
    sh.appendRow(made.row);
    dropCache_();
  } finally {
    lock.releaseLock();
  }
  return { ok: true, events: listEvents_() };
}

// 카카오 장소 검색(키워드). 가게 이름을 넣으면 이름·주소·카카오맵 링크 후보를 최대 8개 돌려준다.
function searchPlace_(q) {
  q = clean_(q, 60).replace(/^'/, '');
  if (!q) return { ok: false, error: '장소 이름을 적어 주세요' };
  const key = PropertiesService.getScriptProperties().getProperty('KAKAO_REST_KEY') || '';
  if (!key) return { ok: false, error: '장소 검색이 꺼져 있어요. 스크립트 속성에 KAKAO_REST_KEY 를 넣어 주세요' };
  const res = UrlFetchApp.fetch('https://dapi.kakao.com/v2/local/search/keyword.json?size=8&query=' + encodeURIComponent(q), {
    headers: { Authorization: 'KakaoAK ' + key },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() === 401) return { ok: false, error: '카카오 API 키가 맞지 않아요. KAKAO_REST_KEY 를 확인해 주세요' };
  if (res.getResponseCode() !== 200) return { ok: false, error: '장소를 찾지 못했어요. 잠시 뒤 다시 시도해 주세요' };
  let docs;
  try {
    docs = JSON.parse(res.getContentText()).documents || [];
  } catch (err) {
    return { ok: false, error: '장소를 찾지 못했어요. 잠시 뒤 다시 시도해 주세요' };
  }
  return {
    ok: true,
    places: docs.map(d => ({
      name: String(d.place_name || ''),
      address: String(d.road_address_name || d.address_name || ''),
      category: String(d.category_name || '').split('>').pop().trim(),
      map: String(d.place_url || '').replace(/^http:\/\//, 'https://'),
    })).filter(p => p.name),
  };
}

// 주최자 페이지용 모임 목록: 모임 정보와 응답 수. 손님 이름·기기 id 는 넣지 않는다.
function listEvents_() {
  const count = {};
  data_(RESP_SHEET, RESP_HEAD).forEach(r => {
    const eid = String(r[1]);
    if (!r[0] || !r[2]) return;
    const c = count[eid] || (count[eid] = { yes: 0, maybe: 0, no: 0 });
    const s = Object.keys(STATUS).find(k => STATUS[k] === String(r[3])) || 'maybe';
    c[s]++;
  });
  const hidden = hiddenIds_();
  return data_(EVENT_SHEET, EVENT_HEAD)
    .map(r => parseEvent_(String(r[0]).trim(), r))
    .filter(Boolean)
    .sort((a, b) => a.when - b.when)
    .map(ev => Object.assign(eventJson_(ev), { count: count[ev.id] || { yes: 0, maybe: 0, no: 0 }, hidden: hidden.indexOf(ev.id) >= 0 }));
}

// k: 로그인한 카카오 계정 번호(없으면 ''). 있으면 그 계정의 응답과, 이 기기의 로그인 전 응답을 mine 으로 표시한다.
function view_(ev, id, k, rows) {
  return {
    ok: true,
    closed: new Date() > ev.deadline,
    event: eventJson_(ev),
    list: list_(ev.id, id, k || '', rows),
  };
}

function eventJson_(ev) {
  return {
    id: ev.id,
    host: ev.host,
    title: ev.title,
    when: ev.when.toISOString(),
    place: ev.place,
    address: ev.address,
    map: ev.map,
    deadline: ev.deadline.toISOString(),
    note: ev.note,
  };
}

function event_(eid) {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(eid)) return null;
  const r = data_(EVENT_SHEET, EVENT_HEAD).find(r => String(r[0]).trim() === eid);
  return r ? parseEvent_(eid, r) : null;
}

// '모임' 탭 한 줄을 모임 객체로 바꾼다. id 나 일시가 이상하면 null.
function parseEvent_(eid, r) {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(eid)) return null;
  const when = toDate_(r[3]);
  if (!when) return null;

  let deadline = toDate_(r[7]);
  if (!deadline) {
    deadline = new Date(when.getTime());
    deadline.setDate(deadline.getDate() - DEADLINE_DAYS_BEFORE);
    deadline.setHours(23, 59, 59, 0);
  } else if (deadline.getHours() === 0 && deadline.getMinutes() === 0 && deadline.getSeconds() === 0) {
    deadline.setHours(23, 59, 59, 0); // 날짜만 적었으면 그날 밤까지
  }

  const map = String(r[6] || '').trim();
  return {
    id: eid,
    host: String(r[1] || '').trim(),
    title: String(r[2] || '').trim(),
    when,
    place: String(r[4] || '').trim(),
    address: String(r[5] || '').trim(),
    map: /^https:\/\//.test(map) ? map : '',
    deadline,
    note: String(r[8] || '').trim(),
  };
}

// rows: 응답 탭 값(이미 읽어 둔 게 있으면 넘긴다). 없으면 캐시/시트에서 읽는다.
function list_(eid, id, k, rows) {
  const code = label => Object.keys(STATUS).find(k => STATUS[k] === label);
  return (rows || data_(RESP_SHEET, RESP_HEAD))
    .filter(r => r[0] && String(r[1]) === eid && r[2])
    .map(r => ({
      n: String(r[2]),
      s: code(String(r[3])) || 'maybe',
      m: String(r[5] || ''),
      mine: k ? String(r[7]) === k || (!r[7] && !!id && r[0] === id) : !!id && r[0] === id,
      p: photo_(r[9]),
    }));
}

// 카카오 프로필 사진 주소만 통과시킨다 (카카오 CDN 의 https 주소). http 로 오면 https 로 바꾼다.
function photo_(v) {
  const u = String(v || '').trim().replace(/^http:\/\//, 'https://');
  return /^https:\/\/[a-z0-9.-]+\.kakaocdn\.net\/[^\s"'<>]{1,400}$/.test(u) ? u : '';
}

function sheet_(name, head) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(head);
    sh.setFrozenRows(1);
  }
  return sh;
}

// 읽기 전용 시트 값. 캐시에 있으면 시트를 열지 않는다. 날짜 칸은 캐시를 거치면 ISO 문자열이 되는데 toDate_ 가 둘 다 읽는다.
// 저장할 줄을 찾을 때는 캐시가 아니라 rows_ 로 시트를 직접 읽는다.
function data_(name, head) {
  const cache = CacheService.getScriptCache();
  const hit = readRows_(cache, 'rows:' + name);
  if (hit) return hit;
  const rows = rows_(sheet_(name, head), head.length);
  putRows_(name, rows);
  return rows;
}

// 시트 값을 캐시에 넣는다. 캐시 한 칸은 100KB 까지라 (한글 3바이트 기준 여유를 두고) 25,000자씩 나눠 담는다.
// 짧으면 예전처럼 'rows:이름' 한 칸에 JSON 을 그대로, 길면 조각들을 먼저 넣고 'rows:이름' 에는 'c:묶음표시:조각수' 를 넣는다.
// 묶음표시가 매번 달라서 다른 저장의 조각과 섞이지 않는다. 조각이 하나라도 없으면 캐시가 없는 것으로 보고 시트를 읽는다.
// 너무 크면(CACHE_PARTS 조각 초과) 넣지 않고, 남아 있던 옛 캐시는 지운다.
const CACHE_PART = 25000;
const CACHE_PARTS = 20;
function putRows_(name, rows) {
  const cache = CacheService.getScriptCache();
  const key = 'rows:' + name;
  const json = JSON.stringify(rows);
  if (json.length <= CACHE_PART) return cache.put(key, json, CACHE_SEC);
  const n = Math.ceil(json.length / CACHE_PART);
  if (n > CACHE_PARTS) return cache.remove(key);
  const tag = Utilities.getUuid().slice(0, 8);
  const parts = {};
  for (let i = 0; i < n; i++) parts[key + ':' + tag + ':' + i] = json.slice(i * CACHE_PART, (i + 1) * CACHE_PART);
  cache.putAll(parts, CACHE_SEC + 30); // 조각이 머리보다 조금 더 오래 남게 해서, 머리만 남고 조각이 사라지는 일을 줄인다
  cache.put(key, 'c:' + tag + ':' + n, CACHE_SEC);
}

// putRows_ 가 넣은 값을 읽는다. 없거나 조각이 빠졌거나 깨졌으면 null.
function readRows_(cache, key) {
  const hit = cache.get(key);
  if (!hit) return null;
  let json = hit;
  const m = /^c:([A-Za-z0-9-]+):(\d+)$/.exec(hit);
  if (m) {
    const keys = [];
    for (let i = 0; i < Number(m[2]); i++) keys.push(key + ':' + m[1] + ':' + i);
    const got = cache.getAll(keys);
    if (keys.some(k => typeof got[k] !== 'string')) return null;
    json = keys.map(k => got[k]).join('');
  }
  try {
    const rows = JSON.parse(json);
    return Array.isArray(rows) ? rows : null;
  } catch (err) {
    return null;
  }
}

function dropCache_() {
  CacheService.getScriptCache().removeAll(['rows:' + EVENT_SHEET, 'rows:' + RESP_SHEET]);
}

// 시트를 손으로 고치면(단순 트리거) 캐시를 지운다. 편집기에서 직접 실행해도 된다.
function onEdit() {
  dropCache_();
}
function clearCache() {
  dropCache_();
}

function rows_(sh, width) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, width).getValues();
}

// 시트 날짜 셀은 Date 로, 글자로 적은 '2026-12-26 18:30' 은 프로젝트 시간대 기준으로 읽는다.
function toDate_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v.getTime()) ? null : new Date(v.getTime());
  const s = String(v || '').trim();
  if (!s) return null;
  const d = new Date(s.replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T'));
  return isNaN(d.getTime()) ? null : d;
}

// 줄바꿈·제어문자 제거, 길이 제한, 시트 수식으로 해석되지 않게 앞에 ' 를 붙인다.
function clean_(v, max) {
  let s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

// clean_ 과 같되 줄바꿈은 남긴다 (제목, 안내 문구).
function cleanText_(v, max) {
  let s = String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
