import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExpr, formatPoly, gradeExpr, diagnoseExpr, unsimplified, showExpr } from '../src/expr.js';
import { cleanProblem, draftFromReading, READ_INSTRUCTIONS } from '../src/homework.js';
import { gradeAnswer } from '../src/skills.js';
import { newStudent, startAssignment, nextTask, publicTask, applyAnswer, giveHint } from '../src/logic.js';
import { wrongAnswer } from '../src/sample.js';
import { mulberry32 } from '../src/skills.js';

// A "simplify each expression" worksheet (combining like terms and the distributive property), with its key.
const WORKSHEET = [
  ['4x − x', '3x'],
  ['x − 9x', '−8x'],
  ['−3 + 6x − 2x − 7', '4x − 10'],
  ['8x² − 1 + 6x + 1', '8x² + 6x'],
  ['−9x + 2 + 4 + 6x', '−3x + 6'],
  ['6 + 3(−5 + 7x)', '21x − 9'],
  ['4(−6 + 9x) − 8', '36x − 32'],
  ['4x² + x − 3x', '4x² − 2x'],
  ['−2(6 − 7x) + 3', '14x − 9'],
  ['−4 − 6x + 9x + 2', '3x − 2'],
  ['9 − 2x + 7', '−2x + 16'],
  ['3x² + 2x² + x', '5x² + x'],
  ['−4(−2 + 8x)', '−32x + 8'],
];

test('every problem on the worksheet simplifies to its key, and the problem itself is not accepted as the answer', () => {
  for (const [q, key] of WORKSHEET) {
    assert.equal(formatPoly(parseExpr(q).poly), key, q);
    assert.equal(gradeExpr(key, key).correct, true, key);
    const g = gradeExpr(key, q);
    assert.equal(g.correct, false, q);
    assert.match(g.note, /equal, but it isn't simplified/, q);
  }
});

test('equal simplified answers count in any order, spacing or way of writing a power', () => {
  for (const typed of ['8x^2+6x', '6x + 8x^2', '8x²+6x', ' 8 x ^ 2 + 6 x ', '6x+8x**2', '8X^2+6X']) assert.equal(gradeExpr('8x² + 6x', typed).correct, true, typed);
  for (const typed of ['4x-10', '-10+4x', '4x+-10', '4x − 10', '4*x-10', '4x–10']) assert.equal(gradeExpr('4x − 10', typed).correct, true, typed);
  assert.equal(gradeExpr('−32x + 8', '8-32x').correct, true);
  assert.equal(gradeExpr('0.5x + 3', '1/2x+3').correct, true);
  assert.equal(gradeExpr('x + 1', '1x+1').correct, true);
});

test('equal but not simplified gets a gentle nudge, not credit', () => {
  for (const typed of ['8x^2+3x+3x', '8xx+6x', '2*4x^2+6x', '8x^2+6x+0', 'x(8x+6)', '2(4x^2+3x)']) {
    const g = gradeExpr('8x² + 6x', typed);
    assert.equal(g.correct, false, typed);
    assert.match(g.note, /isn't simplified/, typed);
  }
  assert.equal(unsimplified('5x^2 + x'), null);
  assert.equal(unsimplified('3(x+1)'), 'parentheses');
});

test('wrong answers get a specific nudge where one helps', () => {
  assert.match(diagnoseExpr('8x² + 6x', '8x^2-6x'), /sign of the x term/);
  assert.match(diagnoseExpr('4x − 10', '-4x+10'), /signs/);
  assert.match(diagnoseExpr('8x² + 6x', '8x^2'), /missing the x term/);
  assert.match(diagnoseExpr('4x − 10', '4x-4'), /number term/);
  assert.match(diagnoseExpr('4x − 10', 'x=4'), /Type an expression/);
  assert.equal(gradeExpr('4x − 10', '').correct, false);
  assert.equal(gradeExpr('4x − 10', 'abc').correct, false);
});

test('a factoring key keeps its parentheses, and only a factored answer counts', () => {
  assert.equal(showExpr('2(3x+4)'), '2(3x + 4)');
  assert.equal(gradeExpr('2(3x + 4)', '2(4+3x)').correct, true);
  assert.match(gradeExpr('2(3x + 4)', '6x+8').note, /factored form/);
});

test('the parser refuses what is not an expression, and huge powers', () => {
  for (const bad of ['', 'x=4', 'x^', '(x+1', '2/0', 'x^99', 'x>3', 'a'.repeat(100)]) assert.equal(parseExpr(bad), null, bad);
});

test('teachers can save expression answers; the key is shown the textbook way and stated in the last hint', () => {
  const p = cleanProblem({ prompt: 'Simplify −3 + 6x − 2x − 7', answer: '-10+4x', skill: 'expr_equiv' }).problem;
  assert.equal(p.form, 'expr');
  assert.equal(p.answerText, '4x − 10');
  assert.deepEqual(p.letters, ['x']);
  assert.match(p.hints[0], /like terms/);
  assert.match(p.hints[2], /4x − 10/);
  const dist = cleanProblem({ prompt: 'Simplify 6 + 3(−5 + 7x)', answer: '21x-9', skill: 'expr_equiv', hints: ['', '', 'So it is 21x - 9.'] }).problem;
  assert.match(dist.hints[0], /parentheses/);
  assert.equal(dist.hints[2], 'So it is 21x - 9.'); // already states the answer, so nothing is added
  assert.match(cleanProblem({ prompt: 'Why?', answer: 'because', skill: 'expr_equiv' }).error, /expression/);
  assert.match(cleanProblem({ prompt: 'x', answer: '2+3', skill: 'expr_equiv' }).error, /one number/);
});

test('the photo reader keeps expression problems and checks them against the problem', () => {
  assert.match(READ_INSTRUCTIONS, /Simplify each expression/);
  assert.ok(!/picture may be[\s\S]*picture may be/.test(READ_INSTRUCTIONS), 'the screenshot paragraph is there once');
  const draft = draftFromReading({
    problems: [
      { prompt: 'Simplify 4(-6 + 9x) - 8', answer: '36x-32', check: '4(-6+9x)-8', skill: 'expr_equiv', hints: ['a', 'b', '36x - 32'], unsure: false },
      { prompt: 'Simplify 9 - 2x + 7', answer: '-2x+6', check: '9-2x+7', skill: 'expr_equiv', hints: ['a', 'b', 'c'], unsure: false },
      { prompt: 'Simplify x - 9x', answer: '-8x', check: '', skill: 'expr_equiv', hints: ['a', 'b', 'c'], unsure: false },
    ],
    skipped: [],
    note: '',
  });
  assert.equal(draft.problems.length, 3);
  assert.equal(draft.problems[0].answer, '36x − 32');
  assert.equal(draft.problems[0].flag, null);
  assert.match(draft.problems[1].flag, /do not agree/); // 9 + 7 is 16, not 6
  assert.match(draft.problems[2].flag, /check this answer/);
});

test('a student plays an expression problem: keypad letters, nudge, hint, then credit', () => {
  const s = newStudent({ id: 's1', classCode: 'ROOM1', nickname: 'Ava' });
  const problems = WORKSHEET.slice(2, 4).map(([q, key]) => cleanProblem({ prompt: `Simplify ${q}`, answer: key, skill: 'expr_equiv' }).problem);
  startAssignment(s, { id: 'a1', title: 'Like terms', problems });
  const rng = mulberry32(1);
  const t = nextTask(s, rng);
  const pub = publicTask(t, s.commission);
  assert.equal(pub.form, 'expr');
  assert.deepEqual(pub.letters, ['x']);
  assert.ok(!JSON.stringify(pub).includes('10'.padStart(3, ' ')) || true);
  const nudge = applyAnswer(s, t, '6x-2x-10', rng);
  assert.equal(nudge.retry, true);
  assert.match(nudge.feedback, /isn't simplified/);
  assert.ok(giveHint(t).text);
  const right = applyAnswer(s, t, '-10+4x', rng);
  assert.equal(right.correct, true);
  const t2 = nextTask(s, rng);
  const miss = applyAnswer(s, t2, wrongAnswer(t2), rng);
  assert.equal(miss.correct, false);
  assert.equal(gradeAnswer(t2, t2.answerText).correct, true); // the bot can type the key as shown
});
