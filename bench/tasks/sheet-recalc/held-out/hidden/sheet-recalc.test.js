import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Sheet } from '../sheet.js';

const sheet = (cells) => { const s = new Sheet(); for (const [c, t] of Object.entries(cells)) s.set(c, t); return s; };
/** The value of each formula in a sheet with these cells. */
const values = (cells, table) => {
  for (const [formula, want] of table) { const s = sheet({ ...cells, Z99: formula }); assert.deepEqual(s.get('Z99'), want, formula); }
};

test('typed values', () => {
  const s = sheet({ A1: ' 12 ', A2: '1e3', A3: '  ', A4: 'Infinity', A5: '-0.5', A6: 'x' });
  assert.deepEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'].map((c) => s.get(c)), [12, 1000, '  ', 'Infinity', -0.5, 'x', null]);
  assert.equal(s.text('A1'), ' 12 ');
  s.set('A1', '');
  assert.equal(s.get('A1'), null);
  assert.equal(s.text('A1'), '');
});

test('operators', () => {
  values({ A1: '6', A2: '2', B1: 'cat', C1: '=1=1', D1: '="5"' }, [
    ['=1-2-3', -4], ['=12/3/2', 2], ['=2+3*4', 14], ['=(2+3)*4', 20], ['=-A1*-2', 12], ['=--2', 2], ['=2*-3', -6], ['= A1 / A2 ', 3], ['=a1+0.5', 6.5],
    ['=1+1&2+2', '24'], ['="a"&1.50&C1&E9&"b"', 'a1.5TRUEb'], ['=1&2=12', '#VALUE!'], ['=1&2="12"', true], ['=1<2=C1', true],
    ['=B1="cat"', true], ['=B1<"dog"', true], ['=C1>E9', true], ['=E9=0', true], ['=E9=""', true], ['=E9=E8', true], ['=E9<>E8', false], ['=B1=1', '#VALUE!'], ['=C1=1', '#VALUE!'], ['=A1>=6', true], ['=A1<>6', false],
    ['=E9', 0], ['=E9+1', 1], ['=-E9+0', 0], ['=B1+1', '#VALUE!'], ['=C1+1', '#VALUE!'], ['=D1+1', '#VALUE!'], ['=1/0', '#DIV/0!'], ['=1/E9', '#DIV/0!'],
  ]);
});

test('functions', () => {
  values({ A1: '1', A2: 'x', A3: '=1=1', B1: '5', B3: '-2' }, [
    ['=SUM(A1:B3)', 4], ['=sum(A1:B3, 10, B1)', 19], ['=MIN(A1:B3)', -2], ['=Max(A1:B3,7)', 7], ['=COUNT(A1:B3)', 3], ['=COUNT(A2, C1, 1+1)', 1], ['=SUM(A2)', 0], ['=SUM(A2:A3)', 0], ['=MIN(C1:C5)', 0],
    ['=SUM(A2&"")', '#VALUE!'], ['=SUM("1")', '#VALUE!'], ['=SUM(A1+B1)*2', 12], ['=-SUM(A1,B1)', -6], ['=SUM(SUM(A1:B1),IF(A3,1,2))', 7], ['=SUM(A1 : B1)', 6],
    ['=IF(A1>0,"yes","no")', 'yes'], ['=IF(0,1/0,3)', 3], ['=IF(C1,1,2)', 2], ['=IF(B3,1,2)', 1], ['=IF("a",1,2)', '#VALUE!'], ['=IF(1,C1,2)', 0], ['=IF(1,C1,2)&"x"', 'x'],
  ]);
});

test('errors', () => {
  values({ A1: '=1/0', A2: '=1+"a"', A3: '=#REF!', B1: '1' }, [
    ['=A1+A2', '#DIV/0!'], ['=A2+A1', '#VALUE!'], ['=B1+A3', '#REF!'], ['=SUM(A1:B2)', '#DIV/0!'], ['=SUM(B1, A2, A1)', '#VALUE!'], ['=COUNT(A3)', '#REF!'], ['="a"+A1', '#DIV/0!'], ['=IF(A1,1,2)', '#DIV/0!'], ['=IF(1,B1,A1)', 1], ['=A1=A1', '#DIV/0!'],
    ['=1+', '#ERROR!'], ['=', '#ERROR!'], ['=(1', '#ERROR!'], ['=1 2', '#ERROR!'], ['=A1:A2', '#ERROR!'], ['=A1:A2+1', '#ERROR!'], ['=IF(1,2)', '#ERROR!'], ['=SUM()', '#ERROR!'], ['="a', '#ERROR!'], ['=1,2', '#ERROR!'], ['=SUM(1,)', '#ERROR!'],
    ['=NOPE(1)', '#NAME?'], ['=IF(0,NOPE(1),2)', 2], ['=NOPE(1)+', '#ERROR!'],
  ]);
});

test('loops: only the cells on them, and what uses those', () => {
  const s = sheet({ A1: '=B1', B1: '=IF(1,5,A1)', C1: '=IF(1,7,A1)', C2: '=IF(0,7,A1)', D1: '=D1', E1: '=SUM(E1:E3)', F1: '=1/0+F2', F2: '=F1' });
  assert.deepEqual(['A1', 'B1', 'C1', 'C2', 'D1', 'E1', 'F1', 'F2'].map((c) => s.get(c)), ['#CYCLE!', '#CYCLE!', 7, '#CYCLE!', '#CYCLE!', '#CYCLE!', '#CYCLE!', '#CYCLE!']);
  s.set('B1', '3');
  assert.deepEqual(['A1', 'C2'].map((c) => s.get(c)), [3, 3]);
  // Two loops that touch, asked for from outside first.
  const t = sheet({ X1: '=A1', A1: '=A2+A3', A2: '=A1', A3: '=A4', A4: '=A3+B1', B1: '=2' });
  assert.deepEqual(['X1', 'B1', 'A4', 'A3', 'A2', 'A1'].map((c) => t.get(c)), ['#CYCLE!', 2, '#CYCLE!', '#CYCLE!', '#CYCLE!', '#CYCLE!']);
});

const after = (formula, change) => { const s = sheet({ H1: formula }); change(s); return s.text('H1'); };

test('inserting a row', () => {
  const at = (n) => (s) => s.insertRow(n);
  assert.equal(after('=A1+A2+$a$3 + b9', at(3)), '=A1+A2+$A$4 + B10');
  assert.equal(after('=SUM(A2:A4)', at(2)), '=SUM(A3:A5)');
  assert.equal(after('=SUM(A2:A4)', at(4)), '=SUM(A2:A5)');
  assert.equal(after('=SUM(A2:A4)', at(5)), '=SUM(A2:A4)');
  assert.equal(after('=sum( a2 : a4 )&"A9 A2:A4"', at(3)), '=sum( a2 : A5 )&"A9 A2:A4"');
  assert.equal(after('A9', at(3)), 'A9');
  const s = sheet({ A1: '1', A2: '2', B2: '=A1+A2', B3: '=B2' });
  s.insertRow(1);
  assert.deepEqual([s.get('A1'), s.get('A2'), s.text('B3'), s.get('B3'), s.get('B4'), s.get('B2')], [null, 1, '=A2+A3', 3, 3, null]);
});

test('deleting a row', () => {
  const at = (n) => (s) => s.deleteRow(n);
  assert.equal(after('=A1+A3+$A$4', at(3)), '=A1+#REF!+$A$3');
  assert.equal(after('=SUM(A2:A4)', at(2)), '=SUM(A2:A3)');
  assert.equal(after('=SUM(A2:A4)', at(4)), '=SUM(A2:A3)');
  assert.equal(after('=SUM(A3:B3, A3)', at(3)), '=SUM(#REF!, #REF!)');
  assert.equal(after('=SUM(A3:A4)', at(2)), '=SUM(A2:A3)');
  const s = sheet({ A1: '1', A2: '2', A3: '3', B1: '=SUM(A1:A3)', B2: '9', C1: '=A2', B3: '=A3+B1' });
  s.deleteRow(2);
  assert.deepEqual([s.get('B1'), s.get('C1'), s.get('B2'), s.get('A3'), s.text('B2')], [4, '#REF!', 7, null, '=A2+B1']);
  s.insertRow(1);
  assert.equal(s.text('C2'), '=#REF!');
});

test('copying', () => {
  const s = sheet({ B2: '=A1+$A1+A$1+$A$1&"B2"&sum(a1:$B$2)', C5: '7', D1: '=AZ1' });
  s.copy('B2', 'C4');
  assert.equal(s.text('C4'), '=B3+$A3+B$1+$A$1&"B2"&sum(B3:$B$2)');
  s.copy('B2', 'A2');
  assert.equal(s.text('A2'), '=#REF!+$A1+#REF!+$A$1&"B2"&sum(#REF!)');
  s.copy('B2', 'B1');
  assert.equal(s.text('B1'), '=#REF!+#REF!+A$1+$A$1&"B2"&sum(#REF!)');
  s.copy('D1', 'E1');
  assert.equal(s.text('E1'), '=BA1');
  s.copy('E1', 'D1');
  assert.equal(s.text('D1'), '=AZ1');
  s.copy('C5', 'C6');
  assert.equal(s.get('C6'), 7);
  s.copy('Q1', 'C6');
  assert.equal(s.get('C6'), null);
});

test('long columns, and only the work that is needed', () => {
  const s = new Sheet();
  s.set('A1', '1');
  for (let i = 2; i <= 20_000; i++) s.set(`A${i}`, `=A${i - 1}+1`);
  assert.equal(s.get('A20000'), 20_000);
  s.set('A1', '=A20000');
  assert.equal(s.get('A10000'), '#CYCLE!');
  s.set('A1', '2');
  s.set('B1', '=SUM(A1:A20000)');
  assert.equal(s.get('B1'), 200_030_000);
  s.set('D1', '=C1*2');
  const t = Date.now();
  for (let i = 0; i < 3000; i++) { s.set('C1', String(i)); assert.equal(s.get('D1'), 2 * i); }
  assert.ok(Date.now() - t < 5000, `took ${Date.now() - t} ms`);
  let wide = 'A1';
  for (let i = 1; i < 60; i++) { s.set(`E${i}`, `=${wide}-${wide}+1`); wide = `E${i}`; }
  assert.equal(s.get('E59'), 1);
});
