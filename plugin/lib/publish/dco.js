// Signed-off-by on every commit. Two sources: the real git history of the package folder (lib/publish/git.js, the only file that
// runs git), or, for a folder that is not in a repository, commit text the person supplies (`git log` output in --commits <file>
// or COMMITS.txt in the package folder). With neither, the check did not run and prepare REFUSES; it never says "passed".

export const COMMITS_FILE = 'COMMITS.txt';
export const COMMITS_HOWTO = 'git log > COMMITS.txt (run it inside your package folder), or pass --commits <file>';
export const NOT_VERIFIED = 'DCO not verified: put the package in a git repository with signed-off commits, or give --commits <file>';

const SIGNOFF = /^Signed-off-by: .+ <.+>$/m;

/** The commits read from git: { hash, message }[] -> the same shape as dcoCheck. A merge commit counts like any other. */
export function dcoCheckCommits(commits) {
  const unsigned = [];
  for (const c of commits) {
    if (!SIGNOFF.test(c.message.replace(/\r/g, ''))) unsigned.push({ id: c.hash.slice(0, 12), subject: c.message.split('\n')[0].trim() });
  }
  return { checked: true, commits: commits.length, unsigned };
}

function hasSignoff(lines) {
  for (const l of lines) {
    const t = l.trim();
    if (t.indexOf('Signed-off-by:') === 0) {
      const rest = t.slice('Signed-off-by:'.length).trim();
      const lt = rest.indexOf('<');
      if (lt > 0 && rest.indexOf('>', lt) > lt + 1) return true;
    }
  }
  return false;
}

function isCommitLine(l) {
  if (l.indexOf('commit ') !== 0) return false;
  const id = l.slice(7).trim().split(' ')[0];
  return id.length >= 7 && /^[0-9a-f]+$/.test(id);
}

/** @param {string|null} text  `git log` output (default format), or null when none was supplied
 *  @returns {{ checked: boolean, commits: number, unsigned: { id: string, subject: string }[] }} merge commits are not counted */
export function dcoCheck(text) {
  if (text === null || text === undefined) return { checked: false, commits: 0, unsigned: [] };
  const blocks = [];
  let cur = null;
  for (const l of String(text).replace(/\r/g, '').split('\n')) {
    if (isCommitLine(l)) {
      cur = { id: l.slice(7).trim().split(' ')[0].slice(0, 12), head: [], msg: [] };
      blocks.push(cur);
    } else if (cur) {
      if (l.indexOf('    ') === 0 || l === '') cur.msg.push(l);
      else cur.head.push(l);
    }
  }
  const unsigned = [];
  let n = 0;
  for (const b of blocks) {
    if (b.head.some((h) => h.indexOf('Merge:') === 0)) continue;
    n++;
    const body = b.msg.filter((l) => l.trim() !== '');
    if (!hasSignoff(b.msg)) unsigned.push({ id: b.id, subject: body.length ? body[0].trim() : '' });
  }
  return { checked: true, commits: n, unsigned };
}
