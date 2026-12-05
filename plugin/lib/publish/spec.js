// One scenario per requirement, with a linear reader (no backtracking patterns).
//   requirementIds(specText)   -> ids defined in SPEC.md: an id that starts a line, a list item, a heading or a table row
//   scenarios(featureText)     -> [{ name, line, reqs: string[] }]   (the @<id> tags on the lines above a Scenario)
//   checkCoverage(spec, feature) -> { problems: string[] }

const isUp = (c) => c >= 'A' && c <= 'Z';
const isDigit = (c) => c >= '0' && c <= '9';
const isLow = (c) => c >= 'a' && c <= 'z';
const isIdChar = (c) => isUp(c) || isDigit(c) || c === '-';

/** Read a requirement id at position i, or ''. Forms: SRG-001, REQ-CART-012, REQ-CART-012a: an upper-case first part of 2 to 7
 *  letters or digits starting with a letter, optional upper-case middle parts, then 2 to 4 digits and at most one lower-case letter.
 *  One pass, no backtracking. */
function readId(s, i) {
  if (!isUp(s[i] || '')) return '';
  let j = i;
  while (j < s.length && isIdChar(s[j])) j++;
  let end = j;
  if (j < s.length && isLow(s[j]) && !(j + 1 < s.length && (isLow(s[j + 1]) || isDigit(s[j + 1]) || isUp(s[j + 1])))) end = j + 1; // one trailing letter (012a)
  const run = s.slice(i, j);
  const parts = run.split('-');
  if (parts.length < 2) return '';
  const last = parts[parts.length - 1];
  if (last.length < 2 || last.length > 4) return '';
  for (let k = 0; k < last.length; k++) if (!isDigit(last[k])) return '';
  const first = parts[0];
  if (first.length < 2 || first.length > 7) return '';
  for (let k = 1; k < parts.length - 1; k++) {
    if (parts[k].length === 0 || !isUp(parts[k][0])) return '';
  }
  return s.slice(i, end);
}

function skipDecor(line) {
  let i = 0;
  const skip = ' \t|*#->_`';
  while (i < line.length && skip.indexOf(line[i]) !== -1) i++;
  return i;
}

export function requirementIds(specText) {
  const ids = [];
  for (const line of String(specText).split('\n')) {
    const id = readId(line, skipDecor(line));
    if (id && ids.indexOf(id) === -1) ids.push(id);
  }
  return ids;
}

export function scenarios(featureText) {
  const out = [];
  let tags = [];
  const lines = String(featureText).split('\n');
  for (let n = 0; n < lines.length; n++) {
    const t = lines[n].trim();
    if (t[0] === '@') {
      tags = tags.concat(t.split(/\s+/));
    } else if (t.startsWith('Scenario')) {
      const colon = t.indexOf(':');
      const reqs = [];
      for (const tag of tags) {
        if (tag[0] === '@') {
          const id = readId(tag, 1);
          if (id && reqs.indexOf(id) === -1) reqs.push(id);
        }
      }
      out.push({ name: colon === -1 ? t : t.slice(colon + 1).trim(), line: n + 1, reqs });
      tags = [];
    } else if (t !== '' && t[0] !== '#') {
      tags = []; // tags belong to the next Scenario only when they sit directly above it (Feature: lines and steps reset them)
    }
  }
  return out;
}

export function checkCoverage(specText, featureText) {
  const problems = [];
  const reqs = requirementIds(specText);
  const scs = scenarios(featureText);
  if (reqs.length === 0) problems.push('SPEC.md names no requirement (REQ-... ids)');
  for (const id of reqs) {
    const n = scs.filter((s) => s.reqs.indexOf(id) !== -1).length;
    if (n === 0) problems.push(id + ' has no scenario in ac.feature');
    else if (n > 1) problems.push(id + ' has ' + n + ' scenarios in ac.feature (exactly one is required)');
  }
  for (const s of scs) {
    if (s.reqs.length === 0) problems.push('scenario "' + s.name + '" (ac.feature line ' + s.line + ') names no requirement');
  }
  return { problems, requirements: reqs, scenarios: scs.length };
}

/** Does SPEC.md carry an Interface section (a heading `## Interface` or `## <n>. Interface`, any level and numbering, any case) with text under it? */
export function hasInterfaceSection(specText) {
  const lines = String(specText).split('\n');
  for (let n = 0; n < lines.length; n++) {
    const t = lines[n].trim();
    if (t[0] !== '#') continue;
    let level = 0;
    while (t[level] === '#') level++;
    let k = level;
    while (k < t.length && (t[k] === ' ' || t[k] === '\t' || isDigit(t[k]) || t[k] === '.')) k++;
    if (t.slice(k).trim().toLowerCase() !== 'interface') continue;
    for (let m = n + 1; m < lines.length; m++) {
      const u = lines[m].trim();
      if (u === '') continue;
      if (u[0] === '#') {
        let l2 = 0;
        while (u[l2] === '#') l2++;
        if (l2 <= level) return false;
        continue; // a sub-heading is part of the section; keep looking for text
      }
      return true;
    }
    return false;
  }
  return false;
}
