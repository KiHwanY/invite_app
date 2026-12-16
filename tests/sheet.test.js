// Code.gs 의 줄 지우기(deleteRows_)를 가짜 시트로 직접 점검한다. (npm test 가 부른다)
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const CODE = path.join(__dirname, '..', 'apps-script', 'Code.gs');

// 실제 시트처럼: 머리글(1줄) 아래 데이터. 고정 안 된 줄을 모두 지우려 하면 오류를 낸다.
function fakeSheet(data) {
  const rows = data.map(r => r.slice());
  const calls = [];
  return {
    rows,
    calls,
    deleteRows(start, n) {
      calls.push(['del', start, n]);
      if (start - 2 === 0 && n === rows.length) throw new Error('고정되지 않은 줄을 모두 지울 수 없어요');
      rows.splice(start - 2, n);
    },
    getRange: (r, c, nr) => ({ clearContent() { calls.push(['clear', r, nr]); rows.splice(r - 2, nr); } }),
  };
}

module.exports = function sheetTest(t) {
  const ok = t.ok;
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(CODE, 'utf8'), ctx, { filename: 'apps-script/Code.gs' });
  const data = ['a', 'b', 'a', 'a', 'c', 'a'].map((e, i) => ['dev' + i, e]);

  let sh = fakeSheet(data);
  let n = ctx.deleteRows_(sh, data, r => r[1] === 'a');
  ok('delete rows: count', n === 4, n);
  ok('delete rows: rest kept in order', JSON.stringify(sh.rows.map(r => r[0])) === '["dev1","dev4"]', sh.rows);
  ok('delete rows: runs bottom-up', JSON.stringify(sh.calls) === '[["del",7,1],["del",4,2],["del",2,1]]', sh.calls);

  sh = fakeSheet(data);
  n = ctx.deleteRows_(sh, data, () => true);
  ok('delete all rows: clears instead of delete', n === 6 && sh.rows.length === 0 && sh.calls.length === 1 && sh.calls[0][0] === 'clear', sh.calls);

  sh = fakeSheet(data);
  ok('delete none', ctx.deleteRows_(sh, data, () => false) === 0 && sh.calls.length === 0);
  ok('delete from empty', ctx.deleteRows_(fakeSheet([]), [], () => true) === 0);
};
