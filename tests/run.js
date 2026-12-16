#!/usr/bin/env node
/**
 * 테스트 모음. 실행: npm test
 *
 * - tests/cache.test.js : Code.gs 시트 캐시(큰 시트 나눠 담기)를 가짜 CacheService 로 직접 점검
 * - tests/sheet.test.js : Code.gs 줄 지우기(이어진 줄 한 번에, 모두 지울 때는 값 비우기)
 * - tests/api.test.js   : 로컬 서버 /api 로 주최자·손님·카카오 로그인·저장 흐름 점검
 * - 아래 cleanup        : 주최자 정리 기능(응답 지우기, 모임 숨기기·삭제)
 * - 아래 bigSheet       : 응답이 많은(캐시 한 칸을 넘는) 모임을 읽고 저장해도 명단이 맞는지
 * - 아래 devPages       : 로컬 화면에 가짜 프로필 사진 그림이 나오는지
 *
 * 서버는 빈 포트와 임시 데이터 파일(DEV_DATA)로 따로 띄운다. dev/data.json 과 켜 둔 npm run dev 는 건드리지 않는다.
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

let pass = 0, fail = 0;
const t = {
  ok(name, cond, extra) {
    if (cond) pass++;
    else { fail++; console.log('FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''); }
  },
};

const freePort = () => new Promise((ok, no) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }).on('error', no);
});

// 응답 400줄짜리 모임 'bigparty' 가 들어 있는 임시 데이터
function seed(file) {
  const when = new Date(Date.now() + 20 * 864e5).toISOString();
  const resp = Array.from({ length: 400 }, (_, i) => [
    'big' + String(i).padStart(4, '0') + '-' + 'x'.repeat(30), 'bigparty', '손님' + i, ['갈게요', '고민 중', '못 가요'][i % 3], 0,
    '축하해요 '.repeat(14), '2026-12-14T10:00:00.000Z', String(800000 + i), '카카오' + i, 'http://k.kakaocdn.net/dn/big/p' + i + '_110x110.jpg',
  ]);
  fs.writeFileSync(file, JSON.stringify({
    모임: [
      ['id', '주최자', '제목', '일시', '장소', '주소', '지도 링크', '응답 마감', '안내 문구', '동반 최대'],
      ['bigparty', '큰 모임 주최', '손님이 많은 모임', when, '큰 식당', '서울 어딘가', '', '', '', 0],
    ],
    응답: [['기기 id', '모임 id', '이름', '상태', '동반', '한마디', '수정 시각', '카카오 id', '카카오 이름', '카카오 사진'], ...resp],
  }));
}

async function bigSheet(BASE) {
  const ORIGIN = new URL(BASE).origin + '/';
  const post = async body => (await fetch(BASE, { method: 'POST', body: JSON.stringify(body) })).json();
  const get = async q => (await fetch(BASE + '?' + new URLSearchParams(q))).json();
  const id = 'bigtest' + 'x'.repeat(12);
  const a = await get({ e: 'bigparty', id });
  t.ok('big: first read 400', a.ok && a.list.length === 400, a.list && a.list.length);
  t.ok('big: over old cache limit', JSON.stringify(a.list).length > 30000);
  const b = await get({ e: 'bigparty', id });
  t.ok('big: cached read same', JSON.stringify(a.list) === JSON.stringify(b.list));
  const k = await post({ action: 'kakao', code: 'dev-21', redirect: ORIGIN, answer: { e: 'bigparty', id, n: '새손님', s: 'yes', m: '늦게 합류' } });
  t.ok('big: save after cache', k.ok && k.saved && k.saved.ok && k.saved.list.length === 401, k.saved && k.saved.list && k.saved.list.length);
  const c = await post({ action: 'view', e: 'bigparty', id, t: k.token });
  t.ok('big: read after save has new row', c.ok && c.list.length === 401 && c.list.some(g => g.n === '새손님' && g.mine), c.list && c.list.length);
  t.ok('big: photos kept', c.list.filter(g => g.p.startsWith('https://k.kakaocdn.net/dn/big/')).length === 400);
}

async function cleanup(BASE) {
  const KEY = 'local-edit';
  const ORIGIN = new URL(BASE).origin + '/';
  const post = async body => (await fetch(BASE, { method: 'POST', body: JSON.stringify(body) })).json();
  const get = async q => (await fetch(BASE + '?' + new URLSearchParams(q))).json();
  const when = new Date(Date.now() + 15 * 864e5).toISOString();
  const made = await post({ action: 'create', key: KEY, event: { host: '정리', title: '정리할 모임', when, place: '', address: '', map: '', deadline: '', note: '' } });
  const ev = made.events.find(e => e.title === '정리할 모임');
  const dev = n => 'cleanup' + 'x'.repeat(10) + n;
  await post({ action: 'kakao', code: 'dev-31', redirect: ORIGIN, answer: { e: ev.id, id: dev(1), n: '하나', s: 'yes', m: '' } });
  await post({ action: 'kakao', code: 'dev-32', redirect: ORIGIN, answer: { e: ev.id, id: dev(2), n: '둘', s: 'no', m: '' } });
  // 같은 기기 다른 계정도 따로 지워져야 한다
  await post({ action: 'kakao', code: 'dev-33', redirect: ORIGIN, answer: { e: ev.id, id: dev(1), n: '셋', s: 'maybe', m: '' } });

  for (const action of ['delResponse', 'hide', 'delEvent']) t.ok('cleanup: ' + action + ' needs key', (await post({ action, key: 'bad-bad-bad', e: ev.id, rid: 'x' })).auth === false);

  const rs = await post({ action: 'responses', key: KEY, e: ev.id });
  t.ok('cleanup: responses have rid', rs.responses.length === 3 && rs.responses.every(r => typeof r.rid === 'string' && r.rid.includes('|')), rs.responses);
  const one = rs.responses.find(r => r.n === '하나');
  const d1 = await post({ action: 'delResponse', key: KEY, e: ev.id, rid: one.rid });
  t.ok('cleanup: delete one response', d1.ok && d1.responses.length === 2 && !d1.responses.some(r => r.n === '하나') && d1.responses.some(r => r.n === '셋'), d1);
  const cnt = d1.events.find(e => e.id === ev.id).count;
  t.ok('cleanup: counts updated', cnt.yes === 0 && cnt.no === 1 && cnt.maybe === 1, cnt);
  t.ok('cleanup: guest list updated', (await get({ e: ev.id, id: dev(9) })).list.length === 2);
  const again = await post({ action: 'delResponse', key: KEY, e: ev.id, rid: one.rid });
  t.ok('cleanup: delete twice -> error', again.ok === false, again);
  t.ok('cleanup: rid from other event ignored', (await post({ action: 'delResponse', key: KEY, e: 'bigparty', rid: d1.responses[0].rid })).ok === false);
  t.ok('cleanup: other event untouched', (await get({ e: 'bigparty', id: dev(9) })).list.length === 401);

  const h = await post({ action: 'hide', key: KEY, e: ev.id, hidden: true });
  t.ok('cleanup: hide', h.ok && h.events.find(e => e.id === ev.id).hidden === true && h.events.filter(e => e.hidden).length === 1, h.events);
  t.ok('cleanup: hidden link still opens', (await get({ e: ev.id, id: dev(9) })).ok === true);
  const u = await post({ action: 'hide', key: KEY, e: ev.id, hidden: false });
  t.ok('cleanup: unhide', u.ok && u.events.every(e => !e.hidden), u.events);
  await post({ action: 'hide', key: KEY, e: ev.id, hidden: true });

  const de = await post({ action: 'delEvent', key: KEY, e: ev.id });
  t.ok('cleanup: delete event', de.ok && de.removed === 2 && !de.events.some(e => e.id === ev.id), de);
  t.ok('cleanup: deleted link fails', (await get({ e: ev.id, id: dev(9) })).ok === false);
  t.ok('cleanup: delete unknown event', (await post({ action: 'delEvent', key: KEY, e: ev.id })).ok === false);
  t.ok('cleanup: other event still 401', (await get({ e: 'bigparty', id: dev(9) })).list.length === 401);
}

async function devPages(BASE) {
  const root = new URL(BASE).origin;
  const html = await (await fetch(root + '/?e=bigparty')).text();
  t.ok('dev page: photo swap script', html.includes('/__dev/photo/'));
  const admin = await (await fetch(root + '/admin')).text();
  t.ok('dev admin: photo swap script', admin.includes('/__dev/photo/'));
  const img = await fetch(root + '/__dev/photo/11.svg');
  t.ok('dev photo svg', img.status === 200 && img.headers.get('content-type') === 'image/svg+xml' && (await img.text()).startsWith('<svg'));
  t.ok('dev photo bad path 404', (await fetch(root + '/__dev/photo/x.svg')).status === 404);
}

(async () => {
  require('./cache.test.js')(t);
  require('./sheet.test.js')(t);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'invite-test-'));
  const data = path.join(dir, 'data.json');
  seed(data);
  const port = await freePort();
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'dev', 'server.js')], {
    env: { ...process.env, PORT: String(port), DEV_DATA: data, EDIT_KEY: '', KAKAO_REST_KEY: '', API_DELAY_MS: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stderr.on('data', d => { log += d; });
  try {
    await new Promise((ok, no) => {
      const timer = setTimeout(() => no(new Error('서버가 10초 안에 켜지지 않았어요\n' + log)), 10000);
      srv.stdout.on('data', d => { log += d; if (/켜졌어요/.test(log)) { clearTimeout(timer); ok(); } });
      srv.on('exit', c => no(new Error('서버가 꺼졌어요 (' + c + ')\n' + log)));
    });
    const BASE = `http://127.0.0.1:${port}/api`;
    await require('./api.test.js')(BASE, t);
    await bigSheet(BASE);
    await cleanup(BASE);
    await devPages(BASE);
  } finally {
    srv.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
