#!/usr/bin/env node
/**
 * 로컬 개발 서버: 구글 배포 없이 초대장과 Apps Script 저장소를 함께 띄운다.
 *
 * - apps-script/Code.gs 를 그대로 실행하고, 구글 시트 대신 dev/data.json 에 읽고 쓴다.
 * - index.html, admin.html(/admin) 을 내려줄 때 window.INVITE_API 를 이 서버의 /api 로 바꿔 끼운다. 파일 자체는 바꾸지 않는다.
 * - Code.gs 와 data.json 은 요청마다 다시 읽는다. 고치고 새로고침하면 바로 반영된다.
 *
 * 실행: npm run dev  (또는 node dev/server.js)
 * 포트 변경: PORT=9000 npm run dev
 * 주최자 수정 비밀번호: 기본 local-edit, 바꾸려면 EDIT_KEY=... npm run dev
 * 장소 검색·카카오 로그인: 기본은 가짜(로그인은 '로컬 손님' 계정으로 바로 돌아온다). 실제 카카오는 KAKAO_REST_KEY=... npm run dev
 * 초기화: 서버를 끄고 dev/data.json 을 지운 뒤 다시 실행
 * 느린 Apps Script 흉내: API_DELAY_MS=2500 npm run dev (실제 사이트처럼 /api 응답을 늦춘다)
 * 가짜 카카오 프로필 사진: 화면에서 k.kakaocdn.net/dn/dev/… 주소를 이 서버의 /__dev/photo/N.svg 로 바꿔 보여준다 (파일은 그대로)
 * 테스트: npm test (임시 데이터 파일로 서버를 따로 띄워서 dev/data.json 은 건드리지 않는다)
 */
process.env.TZ = 'Asia/Seoul'; // Apps Script 프로젝트 시간대와 맞춘다

const fs = require('fs');
const http = require('http');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const CODE = path.join(ROOT, 'apps-script', 'Code.gs');
const DATA = process.env.DEV_DATA ? path.resolve(process.env.DEV_DATA) : path.join(__dirname, 'data.json'); // 테스트는 DEV_DATA 로 임시 파일을 쓴다
const PORT = Number(process.env.PORT) || 8787;
const MAX_BODY = 16 * 1024;
const API_DELAY_MS = Number(process.env.API_DELAY_MS) || 0;
// 로컬 전용 주최자 비밀번호 (Apps Script 의 스크립트 속성 EDIT_KEY 대신). 실제 비밀번호는 여기 쓰지 않는다.
const EDIT_KEY = process.env.EDIT_KEY || 'local-edit';
const cache = new Map(); // CacheService 흉내 (서버가 켜져 있는 동안만)
const props = new Map(); // 스크립트 속성 setProperty 흉내 (SIGN_KEY 등, 서버가 켜져 있는 동안만)

// Apps Script Utilities 중 쓰는 것만. 바이트 배열은 Apps Script 처럼 -128~127 정수 배열이다.
const toBuf = v => (typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v.map(b => b & 255)));
const toBytes = buf => Array.from(buf, b => (b > 127 ? b - 256 : b));
const UTILS = {
  Charset: { UTF_8: 'UTF-8' },
  getUuid: () => crypto.randomUUID(),
  computeHmacSha256Signature: (value, key) => toBytes(crypto.createHmac('sha256', toBuf(key)).update(toBuf(value)).digest()),
  base64EncodeWebSafe: data => toBuf(data).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
  base64DecodeWebSafe: str => toBytes(Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
  newBlob: bytes => ({ getDataAsString: () => toBuf(bytes).toString('utf8') }),
};
const KAKAO_REST_KEY = process.env.KAKAO_REST_KEY || '';

// UrlFetchApp 흉내. 카카오 키가 있으면 curl 로 실제 요청하고, 없으면 검색어로 가짜 장소 2개를 만든다.
function urlFetch(url, opt) {
  const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => body });
  if (!KAKAO_REST_KEY && url.startsWith('https://kauth.kakao.com/oauth/token')) {
    return reply(200, JSON.stringify({ access_token: 'fake-access-' + String((opt && opt.payload && opt.payload.code) || '') }));
  }
  if (!KAKAO_REST_KEY && url.startsWith('https://kapi.kakao.com/v2/user/me')) {
    // 가짜 로그인 코드 끝의 숫자로 계정을 나눈다 (dev-1, dev-2 …)
    const n = (String((opt && opt.headers && opt.headers.Authorization) || '').match(/(\d+)$/) || [, '1'])[1];
    return reply(200, JSON.stringify({ id: 900000 + Number(n), kakao_account: { profile: { nickname: '로컬 손님 ' + n, thumbnail_image_url: 'http://k.kakaocdn.net/dn/dev/local' + n + '_110x110.jpg', is_default_image: n === '9' } } }));
  }
  if (!KAKAO_REST_KEY) {
    const q = new URL(url).searchParams.get('query') || '';
    const docs = [1, 2].map(i => ({
      place_name: `${q} ${i}호점`,
      road_address_name: `서울 성동구 연무장길 ${i}0`,
      address_name: `서울 성동구 성수동 ${i}`,
      category_name: '음식점 > 한식',
      place_url: `http://place.map.kakao.com/10000${i}`,
    }));
    return reply(200, JSON.stringify({ documents: docs }));
  }
  const args = ['-s', '-w', '\n%{http_code}', url];
  if (opt && opt.method === 'post') Object.entries(opt.payload || {}).forEach(([k, v]) => args.push('--data-urlencode', `${k}=${v}`));
  Object.entries((opt && opt.headers) || {}).forEach(([k, v]) => args.unshift('-H', `${k}: ${v}`));
  const out = execFileSync('curl', args, { encoding: 'utf8' });
  const i = out.lastIndexOf('\n');
  return reply(Number(out.slice(i + 1)), out.slice(0, i));
}
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/* ---------- 가짜 구글 시트 (dev/data.json) ---------- */

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(DATA, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`dev/data.json 을 읽지 못했어요 (${e.message})`);
  }
}

// 한 줄에 한 행씩 써서 손으로 고치기 쉽게 한다.
function saveData(data) {
  const tabs = Object.entries(data).map(([name, rows]) =>
    `  ${JSON.stringify(name)}: [\n${rows.map(r => '    ' + JSON.stringify(r)).join(',\n')}\n  ]`);
  fs.writeFileSync(DATA, `{\n${tabs.join(',\n')}\n}\n`);
}

const isDate = v => Object.prototype.toString.call(v) === '[object Date]';
const toCell = v => (isDate(v) ? v.toISOString() : v);
// 시트처럼: 빈 칸은 '', 앞의 ' (텍스트 표시)는 읽을 때 떼어낸다.
const fromCell = v => (v === undefined || v === null ? '' : typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v);

// Code.gs 를 새 컨텍스트에서 실행하고 fn(ctx) 결과를 돌려준다. 시트가 바뀌었으면 저장한다.
let dataStamp = 0;
function run(fn) {
  // data.json 을 손으로 고치면 시트 캐시(rows:)를 비운다 (실제 시트의 onEdit 과 같은 역할)
  const stamp = fs.existsSync(DATA) ? fs.statSync(DATA).mtimeMs : 0;
  if (stamp !== dataStamp) { [...cache.keys()].filter(k => k.startsWith('rows:')).forEach(k => cache.delete(k)); }
  const data = loadData();
  let dirty = false;
  const sheet = name => {
    const rows = data[name];
    return {
      appendRow: r => { rows.push(r.map(toCell)); dirty = true; },
      deleteRows: (row, n) => { rows.splice(row - 1, n); dirty = true; },
      getLastRow: () => rows.length,
      setFrozenRows() {},
      getRange: (row, col, nr, nc) => ({
        getValues: () => rows.slice(row - 1, row - 1 + nr).map(r => Array.from({ length: nc }, (_, i) => fromCell(r[col - 1 + i]))),
        setValues: v => { v.forEach((r, i) => { rows[row - 1 + i] = r.map(toCell); }); dirty = true; },
        // 값 비우기. 실제 시트처럼 내용 없는 끝줄은 getLastRow 에 잡히지 않게 잘라낸다
        clearContent: () => { for (let i = 0; i < nr; i++) if (rows[row - 1 + i]) rows[row - 1 + i] = []; while (rows.length && rows[rows.length - 1].every(v => v === '' || v == null)) rows.pop(); dirty = true; },
      }),
    };
  };
  const ctx = {
    console,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: n => (Array.isArray(data[n]) ? sheet(n) : null),
        insertSheet: n => { data[n] = []; dirty = true; return sheet(n); },
      }),
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ content: s, setMimeType() { return this; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (k === 'EDIT_KEY' ? EDIT_KEY : k === 'KAKAO_REST_KEY' ? KAKAO_REST_KEY || 'local-fake' : props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => { props.set(k, String(v)); },
      }),
    },
    Utilities: UTILS,
    UrlFetchApp: { fetch: urlFetch },
    CacheService: {
      getScriptCache: () => ({
        get: k => { const c = cache.get(k); return c && c.until > Date.now() ? c.v : null; },
        put: (k, v, sec) => { cache.set(k, { v: String(v), until: Date.now() + sec * 1000 }); },
        getAll: ks => { const o = {}; ks.forEach(k => { const c = cache.get(k); if (c && c.until > Date.now()) o[k] = c.v; }); return o; },
        putAll: (o, sec) => { Object.entries(o).forEach(([k, v]) => cache.set(k, { v: String(v), until: Date.now() + sec * 1000 })); },
        remove: k => { cache.delete(k); },
        removeAll: ks => { ks.forEach(k => cache.delete(k)); },
      }),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(CODE, 'utf8'), ctx, { filename: 'apps-script/Code.gs' });
  const out = fn(ctx);
  if (dirty) saveData(data);
  dataStamp = fs.existsSync(DATA) ? fs.statSync(DATA).mtimeMs : 0;
  return out;
}

/* ---------- HTTP ---------- */

function send(res, status, type, body) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

function api(req, res, url) {
  const json = out => setTimeout(() => send(res, 200, 'application/json; charset=utf-8', out.content), API_DELAY_MS);
  if (req.method === 'GET') return json(run(ctx => ctx.doGet({ parameter: Object.fromEntries(url.searchParams) })));
  if (req.method !== 'POST') return send(res, 405, 'text/plain; charset=utf-8', 'GET, POST 만 받아요');
  let body = '';
  req.on('data', c => {
    body += c;
    if (body.length > MAX_BODY) { send(res, 413, 'text/plain; charset=utf-8', '요청이 너무 커요'); req.destroy(); }
  });
  req.on('end', () => {
    if (res.writableEnded) return;
    try {
      json(run(ctx => ctx.doPost({ postData: { contents: body } })));
    } catch (e) {
      fail(res, e);
    }
  });
}

function file(res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname === '/admin' ? '/admin.html' : pathname);
  } catch (e) {
    return send(res, 400, 'text/plain; charset=utf-8', '잘못된 주소예요');
  }
  const abs = path.resolve(ROOT, '.' + rel);
  const parts = path.relative(ROOT, abs).split(path.sep);
  const type = TYPES[path.extname(abs).toLowerCase()];
  // 저장소 밖, 숨김 파일(.git 등), 서버·스크립트 폴더, 목록에 없는 확장자는 내주지 않는다.
  const hidden = parts.some(p => p.startsWith('.')) || ['dev', 'apps-script', 'node_modules'].includes(parts[0]);
  if (!abs.startsWith(ROOT + path.sep) || hidden || !type || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    return send(res, 404, 'text/plain; charset=utf-8', '없는 파일이에요');
  }
  let body = fs.readFileSync(abs);
  if (rel === '/index.html' || rel === '/admin.html') {
    body = body.toString('utf8').replace(/window\.INVITE_API\s*=\s*(['"]).*?\1;/, "window.INVITE_API='/api';");
    // 실제 카카오 키가 없으면 카카오 로그인 대신 가짜 코드로 바로 돌아오게 한다
    if (!KAKAO_REST_KEY) body = body.replace('</head>', '<script>window.DEV_FAKE_KAKAO=true;</script>\n' + DEV_PHOTO_JS + '</head>');
  }
  send(res, 200, type, body);
}

// 가짜 카카오 사진 주소(https://k.kakaocdn.net/dn/dev/localN_…)는 실제로 없어서, 화면에 붙는 순간 이 서버의 그림으로 바꾼다.
// 화면 코드의 사진 주소 검사(kakaocdn.net 만 허용)는 그대로 두고 로컬에서만 사진이 보이게 하려는 것이다.
const DEV_PHOTO_JS = `<script>(function(){
  var re=/^https:\\/\\/k\\.kakaocdn\\.net\\/dn\\/dev\\/local(\\d+)_/;
  var fix=function(img){var m=re.exec(img.getAttribute('src')||'');if(m)img.setAttribute('src','/__dev/photo/'+m[1]+'.svg')};
  new MutationObserver(function(list){list.forEach(function(r){
    if(r.type==='attributes')fix(r.target);
    else r.addedNodes.forEach(function(n){if(n.nodeType!==1)return;if(n.tagName==='IMG')fix(n);n.querySelectorAll&&n.querySelectorAll('img').forEach(fix)});
  })}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['src']});
})();</script>
`;
// 계정 번호마다 색이 다른 동그란 그림 (가짜 프로필 사진)
function devPhoto(res, n) {
  const hue = (Number(n) * 67) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="110" height="110" viewBox="0 0 110 110"><rect width="110" height="110" fill="hsl(${hue},65%,62%)"/><circle cx="55" cy="44" r="20" fill="#fff" opacity=".9"/><ellipse cx="55" cy="98" rx="34" ry="26" fill="#fff" opacity=".9"/><text x="96" y="22" font-family="sans-serif" font-size="16" font-weight="700" fill="#fff" text-anchor="end">${n}</text></svg>`;
  send(res, 200, 'image/svg+xml', svg);
}

function fail(res, e) {
  console.error(e);
  if (!res.headersSent) send(res, 500, 'text/plain; charset=utf-8', '서버 오류: ' + e.message);
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    const photo = /^\/__dev\/photo\/(\d{1,3})\.svg$/.exec(url.pathname);
    if (url.pathname === '/api') api(req, res, url);
    else if (photo) devPhoto(res, photo[1]);
    else file(res, url.pathname);
  } catch (e) {
    fail(res, e);
  }
}).listen(PORT, '127.0.0.1', () => {
  run(ctx => ctx.setup()); // 처음이면 모임·응답 탭과 예시 모임을 만든다
  const ids = (loadData()['모임'] || []).slice(1).map(r => String(r[0])).filter(Boolean);
  console.log(`초대장 로컬 서버가 켜졌어요 (Code.gs 는 가짜 시트 dev/data.json 을 써요)`);
  ids.forEach(id => console.log(`  http://localhost:${PORT}/?e=${encodeURIComponent(id)}`));
  console.log(`주최자 페이지: http://localhost:${PORT}/admin`);
  console.log('모임 추가·응답 확인은 dev/data.json 에서 해요. 끄려면 Ctrl+C');
  console.log(`모임 정보 수정: 초대장의 "초대장 도착!" 배지를 5번 누르고 비밀번호 ${process.env.EDIT_KEY ? '(EDIT_KEY 값)' : 'local-edit'}`);
}).on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `${PORT} 포트를 이미 쓰고 있어요. PORT=9000 npm run dev 처럼 다른 포트로 실행해 주세요.` : e.message);
  process.exit(1);
});
