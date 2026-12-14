// Code.gs 의 시트 캐시(putRows_ / readRows_)를 가짜 CacheService 로 직접 점검한다. (npm test 가 부른다)
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const CODE = path.join(__dirname, '..', 'apps-script', 'Code.gs');

// CacheService 흉내. 실제처럼 한 칸이 100KB(바이트)를 넘으면 오류를 낸다.
function fakeCache() {
  const m = new Map();
  const put = (k, v) => {
    if (Buffer.byteLength(String(v), 'utf8') > 100 * 1024) throw new Error('캐시 한 칸 100KB 초과: ' + k);
    m.set(k, String(v));
  };
  return {
    m,
    get: k => (m.has(k) ? m.get(k) : null),
    getAll: ks => Object.fromEntries(ks.filter(k => m.has(k)).map(k => [k, m.get(k)])),
    put,
    putAll: o => Object.entries(o).forEach(([k, v]) => put(k, v)),
    remove: k => m.delete(k),
    removeAll: ks => ks.forEach(k => m.delete(k)),
  };
}

function load(cache) {
  const ctx = { console, CacheService: { getScriptCache: () => cache }, Utilities: { getUuid: () => crypto.randomUUID() } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(CODE, 'utf8'), ctx, { filename: 'apps-script/Code.gs' });
  return ctx;
}

// 응답 탭 한 줄 (한글이 많은 최악에 가깝게)
const row = i => ['기기' + i + '-' + 'x'.repeat(30), 'evt12345', '손님이름열두글자까지' + i, 'yes', 0, '한마디'.repeat(26), '2026-12-14T10:00:00.000Z', String(900000 + i), '카카오닉네임' + i, 'https://k.kakaocdn.net/dn/abc/img_110x110.jpg'];

module.exports = function cacheTest(t) {
  const ok = t.ok;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // 1. 작은 값: 예전처럼 한 칸에 JSON 그대로 (이전 버전 Code.gs 가 남긴 캐시와 같은 모양)
  let c = fakeCache(), g = load(c);
  const small = [row(1), row(2)];
  g.putRows_('응답', small);
  ok('cache small: single slot JSON', c.m.size === 1 && c.get('rows:응답').startsWith('['), [...c.m.keys()]);
  ok('cache small: read back', same(g.readRows_(c, 'rows:응답'), small));

  // 2. 큰 값: 조각으로 나눠 담고 그대로 읽힌다 (예전엔 30,000자 넘으면 캐시를 안 했다)
  c = fakeCache(); g = load(c);
  const big = Array.from({ length: 400 }, (_, i) => row(i));
  const len = JSON.stringify(big).length;
  g.putRows_('응답', big);
  const head = c.get('rows:응답');
  ok('cache big: over old 30k limit', len > 30000, len);
  ok('cache big: chunk header', /^c:[A-Za-z0-9-]+:\d+$/.test(head || ''), head);
  ok('cache big: read back equal', same(g.readRows_(c, 'rows:응답'), big));
  ok('cache big: data_ uses cache', (() => { g.sheet_ = () => { throw new Error('시트를 읽으면 안 돼요'); }; return same(g.data_('응답', []), big); })());

  // 3. 조각 하나가 빠지면 캐시 없음(null) → 시트를 다시 읽는다
  const firstPart = [...c.m.keys()].find(k => k !== 'rows:응답');
  c.remove(firstPart);
  ok('cache big: missing chunk -> miss', g.readRows_(c, 'rows:응답') === null);

  // 4. 다시 저장하면 새 묶음표시를 쓴다 (옛 조각과 섞이지 않음)
  g.putRows_('응답', big.slice(0, 300));
  ok('cache big: new tag on rewrite', c.get('rows:응답') !== head && same(g.readRows_(c, 'rows:응답'), big.slice(0, 300)));

  // 5. 지우기: 머리 칸만 지워도 캐시 없음
  g.dropCache_();
  ok('cache drop', g.readRows_(c, 'rows:응답') === null);

  // 6. 너무 크면(조각 수 초과) 넣지 않고 옛 캐시를 지운다
  c = fakeCache(); g = load(c);
  g.putRows_('응답', small);
  const huge = Array.from({ length: 2000 }, (_, i) => row(i));
  g.putRows_('응답', huge);
  ok('cache huge: not cached, old removed', c.get('rows:응답') === null);

  // 7. 깨진 값은 무시
  c = fakeCache(); g = load(c);
  c.put('rows:응답', '{broken');
  ok('cache broken -> miss', g.readRows_(c, 'rows:응답') === null);
  c.put('rows:응답', 'c:abc:2');
  ok('cache header without chunks -> miss', g.readRows_(c, 'rows:응답') === null);
};
