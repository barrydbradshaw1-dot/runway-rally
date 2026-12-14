// The public welcome page (/welcome/, and the front door at /): what Runway Rally covers, counted
// from the data the app itself uses, and the state, district and school picker. Only public facts go
// out from here: names, cities and grade spans from the NCES school directory, and which standards a
// state's classes see. Math results and the owner's sales data stay owner only (see prospects.js).
import { STATES, STATE_BY_CODE } from './states.js';
import { SKILLS } from './skills.js';
import { standardsFor } from './standards.js';

// Built-in skills by the grade where each is taught: 6 to 8, plus the grade 3 to 5 foundations.
export function skillCounts() {
  const byGrade = { 6: 0, 7: 0, 8: 0 };
  let foundations = 0;
  for (const s of Object.values(SKILLS)) {
    if (s.grade >= 6 && s.grade <= 8) byGrade[s.grade]++;
    else if (s.grade < 6) foundations++;
  }
  const middle = byGrade[6] + byGrade[7] + byGrade[8];
  return { byGrade, middle, foundations, total: middle + foundations };
}

// How each state's classes see standard codes (see standards.js):
//   stateCodes   the state's own codes (Georgia, and states that use Common Core as written)
//   commonCore   Common Core codes, labeled as such (states that adapted Common Core)
//   namesOnly    skill names only (states that wrote their own standards, until a crosswalk exists)
export function standardsCounts() {
  const out = { stateCodes: 0, commonCore: 0, namesOnly: 0 };
  for (const s of STATES) {
    const m = standardsFor(s.code).mapped;
    if (m === 'state') out.stateCodes++;
    else if (m === 'common-core') out.commonCore++;
    else out.namesOnly++;
  }
  return out;
}

// What one state's classes get, in a few words for the picker.
export function stateStandards(code) {
  const std = standardsFor(code);
  const the = /^[A-Z][A-Za-z. ]*'s /.test(std.name) ? std.name : `the ${std.name}`;
  const summary =
    std.mapped === 'state'
      ? `Each skill is shown with its ${std.prefix === 'GA' ? 'Georgia' : 'Common Core'} standard code, the codes ${the} use.`
      : std.mapped === 'common-core'
        ? `Each skill is shown with its Common Core code. ${the.charAt(0).toUpperCase() + the.slice(1)} are built on Common Core, so the topics line up, though ${std.stateName}'s own codes can be numbered differently.`
        : `Skills are shown by name. ${std.stateName} wrote its own standards (${std.name}), and Runway Rally has not matched their codes yet.`;
  return { name: std.name, mapped: std.mapped, summary };
}

export async function publicCoverage(prospects) {
  const t = await prospects.totals();
  const withData = STATES.filter((s) => t.codes?.includes(s.code));
  const hasDc = withData.some((s) => s.code === 'DC');
  return {
    states: withData.filter((s) => s.code !== 'DC').length,
    dc: hasDc,
    districts: t.districts,
    schools: t.schools,
    directorySchoolYear: t.directorySchoolYear,
    skills: skillCounts(),
    standards: standardsCounts(),
    list: withData.map((s) => ({ code: s.code, name: s.name })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (n) => Number(n || 0).toLocaleString('en-US');

// The page's {{rr:...}} spots, filled from publicCoverage(). Unknown spots are left empty.
export function fillWelcome(html, cov) {
  const values = {
    states: num(cov.states),
    dcText: cov.dc ? ' and DC' : '',
    districts: num(cov.districts),
    schools: num(cov.schools),
    skills: num(cov.skills.total),
    middle: num(cov.skills.middle),
    grade6: num(cov.skills.byGrade[6]),
    grade7: num(cov.skills.byGrade[7]),
    grade8: num(cov.skills.byGrade[8]),
    foundations: num(cov.skills.foundations),
    stateCodes: num(cov.standards.stateCodes),
    commonCore: num(cov.standards.commonCore),
    namesOnly: num(cov.standards.namesOnly),
    year: cov.directorySchoolYear || 'latest',
    stateOptions: cov.list.map((s) => `<option value="${esc(s.code)}">${esc(s.name)}</option>`).join(''),
  };
  return html.replace(/\{\{rr:([a-zA-Z0-9]+)\}\}/g, (_, k) => values[k] ?? '');
}

export const knownState = (code) => Boolean(STATE_BY_CODE[String(code || '').toUpperCase()]);
