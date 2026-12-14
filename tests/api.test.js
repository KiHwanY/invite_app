// 로컬 dev 서버(/api)에서 Apps Script(Code.gs) 동작을 처음부터 끝까지 점검한다.
// 혼자 돌리지 않고 tests/run.js 가 임시 데이터로 서버를 띄운 뒤 부른다. (npm test)
const KEY = 'local-edit';

module.exports = async function apiTest(BASE, t) {
  const ok = t.ok;
  const ORIGIN = new URL(BASE).origin + '/';
  const post = async (body) => (await fetch(BASE, { method: 'POST', body: JSON.stringify(body) })).json();
  const get = async (q) => (await fetch(BASE + '?' + new URLSearchParams(q))).json();
  const dev = (n) => 'qa' + 'x'.repeat(16) + n;

  // --- 주최자 ---
  ok('unlock wrong', (await post({ action: 'unlock', key: 'nope-nope' })).auth === false);
  ok('unlock ok', (await post({ action: 'unlock', key: KEY })).ok === true);
  const when = new Date(Date.now() + 10 * 864e5); when.setSeconds(0, 0);
  const created = await post({ action: 'create', key: KEY, event: { host: '큐에이 & 테스트', title: 'QA 모임\n둘째 줄', when: when.toISOString(), place: '=수식가게', address: '서울 어딘가 1', map: '', deadline: '', note: '안내' } });
  ok('create ok', created.ok && Array.isArray(created.events), created);
  const ev = created.events.find(e => e.title.startsWith('QA 모임'));
  ok('create returns new event', !!ev, created.events.map(e => e.title));
  const EID = ev.id;
  ok('id 8 chars', /^[a-z2-9]{8}$/.test(EID), EID);
  ok('formula escaped on read', ev.place === '=수식가게', ev.place);
  ok('default deadline 7 days before 23:59', (() => { const d = new Date(ev.deadline), w = new Date(ev.when); return Math.round((w - d) / 864e5) >= 6 && d.getHours() === 23 && d.getMinutes() === 59; })(), ev.deadline);
  ok('create bad when', (await post({ action: 'create', key: KEY, event: { title: 'x', when: 'nope' } })).ok === false);
  ok('create deadline after when', (await post({ action: 'create', key: KEY, event: { title: 'x', when: when.toISOString(), deadline: '2099-01-01' } })).ok === false);
  ok('create bad map', (await post({ action: 'create', key: KEY, event: { title: 'x', when: when.toISOString(), map: 'http://x' } })).ok === false);
  ok('create no title', (await post({ action: 'create', key: KEY, event: { when: when.toISOString() } })).ok === false);
  const pl = await post({ action: 'place', key: KEY, q: '성수 소반' });
  ok('place search', pl.ok && pl.places.length > 0 && pl.places[0].map.startsWith('https://'), pl);
  ok('place empty', (await post({ action: 'place', key: KEY, q: '' })).ok === false);
  ok('place needs key', (await post({ action: 'place', key: 'bad-bad-bad', q: 'x' })).auth === false);

  // --- 손님: GET / view ---
  const g0 = await get({ e: EID, id: dev(1) });
  ok('GET event', g0.ok && g0.event.id === EID && g0.closed === false && g0.list.length === 0, g0);
  ok('GET unknown event', (await get({ e: 'zzzzzzzz', id: dev(1) })).ok === false);
  ok('GET bad id format', (await get({ e: '../x', id: dev(1) })).ok === false);

  // --- 로그인 없이 저장 거절 ---
  const noTok = await post({ e: EID, id: dev(1), n: '익명', s: 'yes', m: '' });
  ok('save without token rejected', noTok.ok === false && noTok.login === true, noTok);
  ok('save forged token rejected', (await post({ e: EID, id: dev(1), n: '익명', s: 'yes', t: 'eyJrIjoiMSJ9.AAAA' })).login === true);

  // --- 카카오 로그인 + 저장 한 번에 ---
  const k1 = await post({ action: 'kakao', code: 'dev-11', redirect: ORIGIN, answer: { e: EID, id: dev(1), n: '손님하나', s: 'yes', m: '-빼기로 시작' } });
  ok('kakao ok + token + photo', k1.ok && k1.token && /^https:\/\/k\.kakaocdn\.net\//.test(k1.photo), k1);
  ok('kakao no internal who', !('who' in k1));
  ok('kakao saved list', k1.saved && k1.saved.ok && k1.saved.list.length === 1 && k1.saved.list[0].mine && k1.saved.list[0].m === '-빼기로 시작', k1.saved);
  ok('guest list has no kakao name', !JSON.stringify(k1.saved).includes('로컬 손님'), k1.saved);
  const k9 = await post({ action: 'kakao', code: 'dev-9', redirect: ORIGIN });
  ok('default image -> empty photo', k9.ok && k9.photo === '', k9);
  ok('kakao bad redirect', (await post({ action: 'kakao', code: 'dev-1', redirect: 'javascript:x' })).ok === false);

  // --- 토큰으로 보통 저장 / 검증 ---
  const t1 = k1.token;
  const bad = async (b, name) => ok(name, (await post({ e: EID, id: dev(1), t: t1, ...b })).ok === false);
  await bad({ n: '', s: 'yes' }, 'empty name');
  await bad({ n: '이름', s: 'go' }, 'bad status');
  ok('bad device id', (await post({ e: EID, id: 'short', t: t1, n: 'x', s: 'yes' })).ok === false);
  const s2 = await post({ e: EID, id: dev(1), t: t1, n: '이름이아주아주길어요열세글자', s: 'no', m: 'x'.repeat(200) });
  ok('save update same row', s2.ok && s2.list.length === 1 && s2.list[0].s === 'no', s2);
  ok('name clipped 12', s2.list[0].n.length === 12, s2.list[0].n);
  ok('msg clipped 80', s2.list[0].m.length === 80, s2.list[0].m.length);

  // --- 같은 기기 다른 계정 ---
  const k2 = await post({ action: 'kakao', code: 'dev-12', redirect: ORIGIN, answer: { e: EID, id: dev(1), n: '손님둘', s: 'maybe', m: '' } });
  ok('second account new row', k2.saved.list.length === 2, k2.saved.list);
  ok('mine = account 2 only', k2.saved.list.filter(g => g.mine).map(g => g.n).join() === '손님둘', k2.saved.list);
  const v1 = await post({ action: 'view', e: EID, id: dev(1), t: t1 });
  ok('view token1 mine', v1.list.filter(g => g.mine).map(g => g.n).join().startsWith('이름이'), v1.list);
  const gNoTok = await get({ e: EID, id: dev(1) });
  ok('GET mine by device (both)', gNoTok.list.filter(g => g.mine).length === 2);
  ok('GET equals cached save list', JSON.stringify(gNoTok.list.map(g => [g.n, g.s, g.m, g.p])) === JSON.stringify(k2.saved.list.map(g => [g.n, g.s, g.m, g.p])));

  // --- 주최자 목록/응답 보기/수정 ---
  const lst = await post({ action: 'list', key: KEY });
  const mine = lst.events.find(e => e.id === EID);
  ok('admin counts', mine && mine.count.no === 1 && mine.count.maybe === 1 && mine.count.yes === 0, mine && mine.count);
  const rs = await post({ action: 'responses', key: KEY, e: EID });
  ok('responses with kakao names', rs.ok && rs.responses.length === 2 && rs.responses.every(r => r.kn.startsWith('로컬 손님')), rs);
  ok('responses need key', (await post({ action: 'responses', key: 'bad-bad-bad', e: EID })).auth === false);
  const past = new Date(Date.now() - 864e5);
  const ed = await post({ action: 'edit', key: KEY, e: EID, id: dev(1), t: t1, list: true, event: { host: '큐에이', title: 'QA 모임 수정', when: when.toISOString(), place: '가게', address: '', map: 'https://place.map.kakao.com/1', deadline: past.toISOString().slice(0, 10), note: '' } });
  ok('edit ok + events', ed.ok && Array.isArray(ed.events) && ed.event.title === 'QA 모임 수정', ed);
  ok('edit closes event (past deadline)', ed.closed === true, ed.closed);
  ok('edit mine by token', ed.list.filter(g => g.mine).length === 1, ed.list);
  // 마감 후 저장 거절
  const closedSave = await post({ e: EID, id: dev(1), t: t1, n: '늦음', s: 'yes' });
  ok('closed rejects save', closedSave.ok === false && closedSave.closed === true, closedSave);
  const closedKakao = await post({ action: 'kakao', code: 'dev-13', redirect: ORIGIN, answer: { e: EID, id: dev(3), n: '늦음', s: 'yes' } });
  ok('closed kakao+answer: login ok, saved closed', closedKakao.ok && closedKakao.saved.closed === true, closedKakao);

  return EID;
};
