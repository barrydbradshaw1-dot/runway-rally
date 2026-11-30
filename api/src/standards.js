// Which standard codes the teacher console, weekly reports and family pages show beside each skill.
// The skills are written to Georgia's K-12 Mathematics Standards (skills.js). A district in another
// state sees its own state's codes where we can give them accurately:
//   Georgia (or no state)       Georgia codes, as before
//   basis 'common-core'         Common Core codes, which those states use, under the state's own name
//   basis 'adapted'             Common Core codes, labeled as Common Core: the state's own codes can differ
//   basis 'own' (not Georgia)   no codes, only skill names, until someone builds that state's crosswalk
import { SKILLS, SKILL_IDS } from './skills.js';
import { STATE_BY_CODE } from './states.js';

// Common Core State Standards for Mathematics codes each grade 6 to 8 skill practices, at cluster or
// standard level. The sales page (prospects.js) uses these too.
export const CCSS = {
  frac_div: ['6.NS.A.1'],
  dec_mult_div: ['6.NS.B.3'],
  ratio: ['6.RP.A.1'],
  unit_rate: ['6.RP.A.2', '6.RP.A.3b'],
  fdp_convert: ['6.RP.A.3c'],
  percent_of: ['6.RP.A.3c'],
  expr_eval: ['6.EE.A.2c'],
  eq_one_step: ['6.EE.B.7'],
  inequalities: ['6.EE.B.8', '7.EE.B.4b'],
  coord_plane: ['6.NS.C.8'],
  area_volume: ['6.G.A.1', '6.G.A.2', '6.G.A.4'],
  int_add: ['7.NS.A.1'],
  percent: ['7.RP.A.3'],
  int_mult: ['7.NS.A.2'],
  expr_equiv: ['7.EE.A.1'],
  eq_two_step: ['7.EE.B.4a'],
  proportion: ['7.RP.A.2', '7.G.A.1'],
  circles: ['7.G.B.4'],
  probability: ['7.SP.C.5', '7.SP.C.7'],
  exponents: ['8.EE.A.1'],
  sq_roots: ['8.EE.A.2'],
  sci_notation: ['8.EE.A.3', '8.EE.A.4'],
  eq_multi_step: ['8.EE.C.7'],
  slope: ['8.EE.B.6', '8.F.B.4'],
  linear_models: ['8.F.B.4', '8.SP.A.3'],
  systems: ['8.EE.C.8'],
  pythagorean: ['8.G.B.7', '8.G.B.8'],
  volume_curved: ['8.G.C.9'],
};

// The grade 3 to 5 foundation skills in Common Core.
export const CCSS_FOUNDATIONS = {
  mult_facts: ['3.OA.C.7'],
  div_facts: ['3.OA.A.2', '3.OA.C.7'],
  frac_equiv: ['3.NF.A.3', '4.NF.A.1'],
  frac_simplify: ['4.NF.A.1'],
  decimals: ['4.MD.A.2', '5.NBT.B.7'],
  frac_part: ['4.NF.B.4'],
  frac_add: ['4.NF.B.3'],
  frac_add_unlike: ['5.NF.A.1'],
  frac_mult: ['5.NF.B.4'],
};

const ccssFor = (id) => CCSS_FOUNDATIONS[id] || CCSS[id] || [];
const gradeOf = (codes) => (codes.length ? Number(codes[0].split('.')[0]) || null : null);
const skillMap = (codesOf, gradeFn) =>
  Object.fromEntries(
    SKILL_IDS.map((id) => {
      const codes = codesOf(id);
      return [id, { codes, standard: codes.join(', '), grade: gradeFn(id, codes) }];
    }),
  );

const GEORGIA = {
  state: 'GA',
  stateName: 'Georgia',
  name: "Georgia's K-12 Mathematics Standards",
  basis: 'own',
  prefix: 'GA',
  mapped: 'state',
  footer: 'Codes like 7.PAR.3 are Georgia K-12 Mathematics Standards, so you can match them to what is taught in class.',
  footerEs: 'Los códigos como 7.PAR.3 son los Estándares de Matemáticas K-12 de Georgia, para que pueda compararlos con lo que se enseña en clase.',
  skills: skillMap((id) => SKILLS[id].codes, (id) => SKILLS[id].grade),
};

const cache = new Map();

// The standards to show for a state code ('GA', 'CA', ...). Anything unknown, or no state, is Georgia.
export function standardsFor(stateCode) {
  const st = stateCode ? STATE_BY_CODE[String(stateCode).toUpperCase()] : null;
  if (!st || st.code === 'GA') return GEORGIA;
  if (cache.has(st.code)) return cache.get(st.code);
  let out;
  if (st.basis === 'common-core') {
    out = {
      state: st.code,
      stateName: st.name,
      name: st.standards,
      basis: st.basis,
      prefix: 'CCSS',
      mapped: 'state',
      footer: `Codes like 7.EE.B.4a are the Common Core codes that the ${st.standards} use, so you can match them to what is taught in class.`,
      footerEs: `Los códigos como 7.EE.B.4a son los códigos Common Core que usan los ${st.standards}, para que pueda compararlos con lo que se enseña en clase.`,
      skills: skillMap(ccssFor, (id, codes) => gradeOf(codes)),
    };
  } else if (st.basis === 'adapted') {
    out = {
      state: st.code,
      stateName: st.name,
      name: st.standards,
      basis: st.basis,
      prefix: 'CCSS',
      mapped: 'common-core',
      footer: `Codes like 7.EE.B.4a are Common Core codes. The ${st.standards} are built on Common Core, so the topics line up, but ${st.name}'s own codes can be numbered differently.`,
      footerEs: `Los códigos como 7.EE.B.4a son códigos Common Core. Los ${st.standards} se basan en Common Core, así que los temas coinciden, pero los códigos propios de ${st.name} pueden tener otra numeración.`,
      skills: skillMap(ccssFor, (id, codes) => gradeOf(codes)),
    };
  } else {
    out = {
      state: st.code,
      stateName: st.name,
      name: st.standards,
      basis: st.basis,
      prefix: null,
      mapped: 'none',
      footer: `Skills are shown by name. ${st.name} wrote its own standards (${st.standards}), and Runway Rally has not matched its codes yet.`,
      footerEs: `Las habilidades se muestran por nombre. ${st.name} tiene sus propios estándares (${st.standards}) y Runway Rally todavía no ha emparejado sus códigos.`,
      skills: skillMap(() => [], () => null),
    };
  }
  cache.set(st.code, out);
  return out;
}

// The part the teacher console and family pages need, without the per-skill table.
export const standardsBrief = (std) => ({ state: std.state, stateName: std.stateName, name: std.name, prefix: std.prefix, mapped: std.mapped, footer: std.footer, footerEs: std.footerEs });
