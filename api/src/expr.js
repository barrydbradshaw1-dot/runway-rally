// Algebraic expression answers, like 4x − 10 or 8x² + 6x, for "simplify" problems.
//
// An expression is read into a polynomial: a map from each kind of term ("x^2", "x", "" for the plain
// number) to its coefficient. Two answers match when their polynomials are the same, so the order of
// the terms, spaces, x^2 or x², 4x + -10 or 4x − 10 all count. No eval: a small hand-written parser.
//
// For a simplify problem an equal answer is not enough: it must also be simplified (like terms
// combined, parentheses multiplied out). An equal answer that is not simplified gets a gentle
// "simplify it further" and another try, the same way an unsimplified fraction does.

const MAX_LEN = 80;
const MAX_POWER = 12;
const MAX_TERMS = 40;
const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
const TO_SUP = Object.fromEntries(Object.entries(SUP).map(([k, v]) => [v, k]));

// Plain text the parser understands: lower-case letters, - for minus, * for times, ^n for powers.
export function normalizeExpr(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .toLowerCase()
    .replace(/[−–—]/g, '-')
    .replace(/[×·•∙]/g, '*')
    .replace(/÷/g, '/')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => '^' + [...m].map((c) => SUP[c]).join(''))
    .replace(/\*\*/g, '^')
    .replace(/\s+/g, '');
}

const isZero = (v) => Math.abs(v) < 1e-9;

// ---------- polynomials ----------
// A term key lists its letters in order with their powers: "" (a number), "x", "x^2", "x^2y".
function keyOf(powers) {
  return Object.keys(powers)
    .filter((v) => powers[v] > 0)
    .sort()
    .map((v) => (powers[v] === 1 ? v : `${v}^${powers[v]}`))
    .join('');
}
function powersOf(key) {
  const out = {};
  for (const m of key.matchAll(/([a-z])(?:\^(\d+))?/g)) out[m[1]] = Number(m[2] || 1);
  return out;
}
const degreeOf = (key) => Object.values(powersOf(key)).reduce((a, b) => a + b, 0);

function tidy(p) {
  for (const k of Object.keys(p)) if (isZero(p[k])) delete p[k];
  if (Object.keys(p).length > MAX_TERMS) throw new Error('too many terms');
  return p;
}
const constant = (v) => tidy({ '': v });
function add(a, b, sign = 1) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] || 0) + sign * v;
  return tidy(out);
}
function mul(a, b) {
  const out = {};
  for (const [ka, va] of Object.entries(a)) {
    for (const [kb, vb] of Object.entries(b)) {
      const pw = powersOf(ka);
      for (const [v, n] of Object.entries(powersOf(kb))) pw[v] = (pw[v] || 0) + n;
      if (Object.values(pw).some((n) => n > MAX_POWER)) throw new Error('power too big');
      const k = keyOf(pw);
      out[k] = (out[k] || 0) + va * vb;
    }
  }
  return tidy(out);
}
const constValue = (p) => {
  const keys = Object.keys(p);
  if (!keys.length) return 0;
  return keys.length === 1 && keys[0] === '' ? p[''] : null;
};

// ---------- the parser ----------
// sum := term (('+' | '-') term)*      term := signed (('*' | '/')? signed)*   (2x and 3(x+1) multiply)
// signed := ('+' | '-')* power          power := atom ('^' whole number)?      atom := number | letter | ( sum )
function parse(s) {
  let i = 0;
  const peek = () => s[i];
  const startsFactor = (c) => c !== undefined && /[0-9.a-z(]/.test(c);
  function number() {
    const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
    if (!m) throw new Error('number');
    i += m[0].length;
    return Number(m[0]);
  }
  function atom() {
    const c = peek();
    if (c === '(') {
      i++;
      const v = sum();
      if (peek() !== ')') throw new Error(')');
      i++;
      return v;
    }
    if (c !== undefined && /[a-z]/.test(c)) {
      i++;
      return { [c]: 1 };
    }
    return constant(number());
  }
  function power() {
    const base = atom();
    if (peek() !== '^') return base;
    i++;
    const m = /^\d+/.exec(s.slice(i));
    if (!m) throw new Error('power');
    i += m[0].length;
    const n = Number(m[0]);
    if (n > MAX_POWER) throw new Error('power too big');
    let out = constant(1);
    for (let k = 0; k < n; k++) out = mul(out, base);
    return out;
  }
  function signed() {
    let sign = 1;
    while (peek() === '+' || peek() === '-') {
      if (s[i] === '-') sign = -sign;
      i++;
    }
    const v = power();
    return sign < 0 ? mul(constant(-1), v) : v;
  }
  function term() {
    let v = signed();
    for (;;) {
      const c = peek();
      if (c === '*') {
        i++;
        v = mul(v, signed());
      } else if (c === '/') {
        i++;
        const d = constValue(signed());
        if (d === null || isZero(d)) throw new Error('divide');
        v = mul(v, constant(1 / d));
      } else if (startsFactor(c)) {
        v = mul(v, power());
      } else return v;
    }
  }
  function sum() {
    let v = term();
    while (peek() === '+' || peek() === '-') {
      const sign = s[i++] === '+' ? 1 : -1;
      v = add(v, term(), sign);
    }
    return v;
  }
  const v = sum();
  if (i !== s.length) throw new Error('left over');
  return v;
}

// Reads an expression. Returns { poly, letters } or null when it is not one we can read.
export function parseExpr(raw) {
  const s = normalizeExpr(raw);
  if (!s || s.length > MAX_LEN || !/^[0-9.a-z+\-*/^()]+$/.test(s)) return null;
  // a word is not an expression: three letters in a row, or more than three different letters
  if (/[a-z]{3}/.test(s) || new Set(s.match(/[a-z]/g) || []).size > 3) return null;
  try {
    const poly = parse(s);
    const letters = [...new Set(s.match(/[a-z]/g) || [])].sort();
    return { poly, letters };
  } catch {
    return null;
  }
}

export function samePoly(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const x = a[k] || 0;
    const y = b[k] || 0;
    if (Math.abs(x - y) > 1e-9 * Math.max(1, Math.abs(x), Math.abs(y))) return false;
  }
  return true;
}

// ---------- writing an expression the way a textbook does ----------
function coefText(v) {
  const a = Math.abs(v);
  if (Number.isInteger(a) || String(a).length <= 6) return String(Number(a.toFixed(6)));
  for (let d = 2; d <= 100; d++) if (Math.abs(a * d - Math.round(a * d)) < 1e-9) return `(${Math.round(a * d)}/${d})`;
  return String(Number(a.toFixed(4)));
}
const supText = (key) => key.replace(/\^(\d+)/g, (_, n) => [...n].map((c) => TO_SUP[c]).join(''));

// Highest power first, plain number last: "8x² + 6x", "−32x + 8".
export function formatPoly(p) {
  const keys = Object.keys(p).sort((a, b) => degreeOf(b) - degreeOf(a) || (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  if (!keys.length) return '0';
  return keys
    .map((k, n) => {
      const v = p[k];
      const c = k === '' ? coefText(v) : isZero(Math.abs(v) - 1) ? '' : coefText(v);
      const body = c + supText(k);
      if (n === 0) return v < 0 ? `−${body}` : body;
      return v < 0 ? ` − ${body}` : ` + ${body}`;
    })
    .join('');
}

// ---------- is the student's answer simplified? ----------
// Simplified means: no parentheses, each term written once (like terms combined), no term that is
// zero, and each term is one number times letters, each letter written once (8x², not 8xx or 2·4x²).
// Returns null when it is simplified, or what is left to do: 'parentheses' or 'like-terms'.
export function unsimplified(raw) {
  const s = normalizeExpr(raw);
  if (/[()]/.test(s)) return 'parentheses';
  // split into top-level terms; a sign right after another operator (4x+-10) belongs to the term
  const terms = [];
  let cur = '';
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if ((c === '+' || c === '-') && cur && !/[+\-*/^]$/.test(cur)) {
      terms.push(cur);
      cur = c === '-' ? '-' : '';
    } else cur += c;
  }
  if (cur) terms.push(cur);
  const seen = new Set();
  for (const t of terms) {
    const r = parseExpr(t);
    if (!r) return 'like-terms';
    const keys = Object.keys(r.poly);
    if (keys.length === 0 && terms.length > 1) return 'like-terms'; // a term that is zero, like + 0x
    if (keys.length > 1) return 'like-terms';
    const body = t.replace(/^[+-]+/, '');
    if (/\d\^/.test(body)) return 'like-terms'; // a number to a power, like 2^3x
    const numbers = body.replace(/\^\d+/g, '').replace(/\d+(\.\d+)?\/\d+(\.\d+)?/g, 'N').match(/N|\d+\.?\d*|\.\d+/g) || [];
    const letters = body.match(/[a-z]/g) || [];
    if (numbers.length > 1 || new Set(letters).size !== letters.length) return 'like-terms';
    const key = keys[0] ?? '';
    if (seen.has(key)) return 'like-terms';
    seen.add(key);
  }
  return null;
}

// ---------- grading ----------
// A key written with parentheses, like 2(3x + 4), is a factoring answer and is kept as written.
export const isFactored = (text) => /[()]/.test(normalizeExpr(String(text ?? '')));

// How an answer key is shown to students: textbook order, or as the teacher wrote it when factored.
export function showExpr(text) {
  const r = parseExpr(text);
  if (!r) return null;
  if (!isFactored(text)) return formatPoly(r.poly);
  return normalizeExpr(text)
    .replace(/\*/g, '')
    .replace(/\^(\d+)/g, (_, n) => [...n].map((c) => TO_SUP[c]).join(''))
    .replace(/(?<=[0-9a-z)⁰¹²³⁴⁵⁶⁷⁸⁹])([+-])/g, ' $1 ')
    .replace(/-/g, '−');
}

const TERM_NAME = (key) => (key === '' ? 'number term' : `${supText(key)} term`);

// { correct, parsed, note } for an expression answer, like gradeAnswer does for numbers.
export function gradeExpr(answerText, raw) {
  const want = parseExpr(answerText);
  const got = typeof raw === 'string' ? parseExpr(raw) : typeof raw === 'number' ? parseExpr(String(raw)) : null;
  if (!want) return { correct: false, parsed: null };
  if (!got) return { correct: false, parsed: null, note: 'Type an expression like 4x − 10. Use the x key for x and ^ for a power, like x^2.' };
  if (!samePoly(got.poly, want.poly)) return { correct: false, parsed: got };
  // A factoring problem: the key is written with parentheses, so the answer should be too.
  if (isFactored(answerText)) {
    if (isFactored(raw)) return { correct: true, parsed: got };
    return { correct: false, parsed: got, note: "That's equal, but this one asks for the factored form, with parentheses. Find what every term has in common and take it out." };
  }
  const left = unsimplified(raw);
  if (left === 'parentheses') return { correct: false, parsed: got, note: "That's equal, but it isn't simplified yet. Multiply out the parentheses, then combine like terms." };
  if (left) return { correct: false, parsed: got, note: "That's equal, but it isn't simplified yet. Combine the like terms so each kind of term is written once." };
  return { correct: true, parsed: got };
}

// A specific nudge for a wrong expression: the signs, or which kind of term to look at again.
export function diagnoseExpr(answerText, raw) {
  const g = gradeExpr(answerText, raw);
  if (g.correct) return null;
  if (g.note) return g.note;
  const want = parseExpr(answerText)?.poly;
  const got = g.parsed?.poly;
  if (!want || !got) return null;
  if (samePoly(got, mul(want, constant(-1)))) return 'So close. Check the signs: every term has the opposite sign.';
  const keys = [...new Set([...Object.keys(want), ...Object.keys(got)])];
  const off = keys.filter((k) => !samePoly({ [k]: got[k] || 0 }, { [k]: want[k] || 0 }));
  if (off.length === 1 && keys.length > 1) {
    const k = off[0];
    if (!(k in got)) return `Almost. You're missing the ${TERM_NAME(k)}.`;
    if (!(k in want)) return `Almost. Check the ${TERM_NAME(k)}: it should not be there.`;
    if (isZero(got[k] + want[k])) return `Almost. Check the sign of the ${TERM_NAME(k)}.`;
    return `Almost. Your other terms are right. Check the ${TERM_NAME(k)}.`;
  }
  return null;
}

// True when a hint already states this answer, however it is spaced or written.
export function mentionsExpr(text, answerText) {
  const flat = (s) => normalizeExpr(s).replace(/\*/g, '');
  return flat(text).includes(flat(answerText));
}
