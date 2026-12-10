// Where the reuse records live. NeverTwice's own folder is `<project>/.never-twice/decisions/` (the record format is unchanged). The
// older folder `<project>/.willgt/decisions/` is still READ, and its NeverTwice records (`*.reuse.yaml`) are MOVED once into the new
// folder. The old folder is also used by other tools for other files: only `*.reuse.yaml` files are ever touched there.
// Local only: fs and path. A move never loses a record: copy, check the bytes are identical, only then remove the old file; if anything
// cannot be done, nothing moves and the old folder keeps being read.

import fs from 'node:fs';
import path from 'node:path';

export const DECISIONS_DIR = path.join('.never-twice', 'decisions');
export const OLD_DECISIONS_DIR = path.join('.willgt', 'decisions');
export const RECORD_SUFFIX = '.reuse.yaml';
export const MARKER = '.migrated-from-willgt';

/** The migration note of a project (its existence is the sign that the move of the records is DONE, and it is written only when every old record was moved). */
export function noteFile(projectDir) { return path.join(projectDir, DECISIONS_DIR, MARKER); }
export function recordsMigrated(projectDir) { try { return fs.statSync(noteFile(projectDir)).isFile(); } catch { return false; } }
/** The names the note says were set aside ("ignored": old-folder records that appeared AFTER the move; they are never read and never moved). */
function noteIgnored(projectDir) {
  const out = new Set();
  try { for (const l of fs.readFileSync(noteFile(projectDir), 'utf8').split('\n')) { const m = /^ignored in \.willgt\/decisions[^:]*: (.*)$/.exec(l); if (m) m[1].split(', ').forEach((n) => out.add(n)); } } catch { /* none */ }
  return out;
}
const isRecord = (n) => n.endsWith(RECORD_SUFFIX);
// The saved older copy of a collision (<id>.from-willgt.reuse.yaml, <id>.from-willgt-2.reuse.yaml, ...): the person's older record kept for them to read, NOT one more record of a search.
const COLLISION = /\.from-willgt(-\d+)?\.reuse\.yaml$/;
const listRecords = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && isRecord(e.name)).map((e) => e.name).sort(); } catch { return []; } };

/** Is this path, resolved through every link, inside the project (also resolved)? A folder that leads outside the project is never read or written. */
export function insideProject(projectDir, p) {
  try {
    const root = fs.realpathSync(projectDir); const real = fs.realpathSync(p);
    return real === root || real.startsWith(root + path.sep);
  } catch { return false; }
}
/** The first path on the way (under the project) that is a symbolic link, or null. Checked with lstat, one component at a time. */
export function firstLink(projectDir, rel) {
  let cur = projectDir;
  for (const part of rel.split(path.sep)) {
    cur = path.join(cur, part);
    try { if (fs.lstatSync(cur).isSymbolicLink()) return path.relative(projectDir, cur).split(path.sep).join('/'); } catch { return null; }
  }
  return null;
}

/** Every record folder to read, new first: [{ dir, legacy }], only the ones that exist and stay inside the project (a link inside the project may be read). */
export function recordDirs(projectDir) {
  const out = [];
  for (const [rel, legacy] of [[DECISIONS_DIR, false], [OLD_DECISIONS_DIR, true]]) {
    const dir = path.join(projectDir, rel);
    // once the records were moved, a record that shows up in the old folder is NOT a choice of the person: it is never read (see migrateDecisions)
    if (legacy && recordsMigrated(projectDir)) continue;
    try { if (fs.statSync(dir).isDirectory() && insideProject(projectDir, dir)) out.push({ dir, legacy }); } catch { /* absent */ }
  }
  return out;
}

/** Copy to a temporary name in the folder of the target, check the bytes, flush, then LINK it to the final name and remove the temporary name: a half-copied file is never
 *  the active file, and a file that already holds the final name is never replaced (the link fails with EEXIST: the first writer wins). Where the file system cannot
 *  link, the last step is a check and a rename. */
export function copyAtomic(src, destDir, finalName, bytes) {
  const tmp = path.join(destDir, `.${finalName}.tmp-${process.pid}`);
  try {
    fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL);
    if (!fs.readFileSync(tmp).equals(bytes)) throw new Error('the copy differs from the original');
    const fd = fs.openSync(tmp, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    const final = path.join(destDir, finalName);
    try { fs.linkSync(tmp, final); fs.unlinkSync(tmp); } catch (e) {
      if (e.code === 'EEXIST') throw e;
      if (fs.existsSync(final)) { const x = new Error(`${finalName} already exists`); x.code = 'EEXIST'; throw x; }
      fs.renameSync(tmp, final); // no hard links here (EPERM, ENOTSUP, EXDEV, ...)
    }
  } catch (e) { try { fs.unlinkSync(tmp); } catch { /* nothing to remove */ } throw e; }
}
/** A leftover temporary file of a copy that was cut short (a crash, a kill) is not a record: remove it when the process that made it is gone. */
export function cleanLeftovers(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    const m = /^\..+\.tmp-(\d+)$/.exec(n);
    if (!m) continue;
    let alive = false;
    try { process.kill(Number(m[1]), 0); alive = Number(m[1]) !== process.pid; } catch (e) { alive = e.code === 'EPERM'; }
    if (!alive) { try { fs.unlinkSync(path.join(dir, n)); } catch { /* left */ } }
  }
}

/** The record files of a project from both folders: a feature id in both counts once (the new folder wins). [{ name, file, legacy, shadowedLegacy }] */
export function listRecordFiles(projectDir) {
  const seen = new Map();
  for (const { dir, legacy } of recordDirs(projectDir)) {
    for (const name of listRecords(dir)) {
      if (COLLISION.test(name)) continue; // NB-7: the saved older copy of a collision is not read as one more record
      if (!seen.has(name)) seen.set(name, { name, file: path.join(dir, name), legacy, shadowedLegacy: false });
      else seen.get(name).shadowedLegacy = true;
    }
  }
  return [...seen.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Where to read or write the record of a feature: the new folder, unless only the old folder holds it (it is then updated in place, never forked). */
export function recordFile(projectDir, featureId) {
  const name = `${featureId}${RECORD_SUFFIX}`;
  const fresh = path.join(projectDir, DECISIONS_DIR, name);
  if (fs.existsSync(fresh)) return fresh;
  const old = path.join(projectDir, OLD_DECISIONS_DIR, name);
  return !recordsMigrated(projectDir) && fs.existsSync(old) ? old : fresh;
}

function canWrite(dir) { try { fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK); return true; } catch { return false; } }

/**
 * Move the NeverTwice records of the old folder into the new one, once.
 * @returns {{ moved: string[], renamed: { from: string, to: string }[], refused: string|null, lines: string[] }}
 *   lines: plain sentences for the person (empty when there was nothing to do)
 */
export function migrateDecisions(projectDir) {
  const res = { moved: [], renamed: [], refused: null, lines: [] };
  if (!projectDir) return res;
  const oldDir = path.join(projectDir, OLD_DECISIONS_DIR);
  const newDir = path.join(projectDir, DECISIONS_DIR);
  if (recordsMigrated(projectDir)) {
    // the move is done: an old-folder record that appeared since was not written by the person's own command and is never read or moved; say so once
    const seen = noteIgnored(projectDir); const fresh = listRecords(oldDir).filter((n) => !seen.has(n));
    if (fresh.length) {
      try { fs.appendFileSync(noteFile(projectDir), `ignored in .willgt/decisions (appeared after the move; never read): ${fresh.join(', ')}\n`); } catch { /* the note is a courtesy */ }
      res.lines.push(`Not read: ${fresh.join(', ')} in .willgt/decisions/ appeared after your records were moved to .never-twice/decisions/. NeverTwice reads records only from .never-twice/decisions/ now.`);
    }
    return res;
  }
  const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
  if (!exists(oldDir)) return res;
  const names = listRecords(oldDir);
  if (names.length === 0 && !firstLink(projectDir, OLD_DECISIONS_DIR)) return res;
  const stop = (why) => { res.refused = why; res.lines.push(`Your reuse records are still in ${OLD_DECISIONS_DIR.split(path.sep).join('/')}/ and are read from there: they could not be moved to ${DECISIONS_DIR.split(path.sep).join('/')}/ (${why}). Nothing was changed.`); return res; };
  // a link on the way (a folder that is a link, or whose parent is) is never followed to move or delete anything
  for (const rel of [OLD_DECISIONS_DIR, DECISIONS_DIR]) {
    const link = firstLink(projectDir, rel);
    if (link) return stop(`${link} is a link, and records are never moved through a link`);
  }
  if (names.length === 0) return res;
  if (!canWrite(oldDir)) return stop('the old folder is read-only');
  try { fs.mkdirSync(newDir, { recursive: true }); } catch (e) { return stop(`the new folder cannot be created: ${e.code || e.message}`); }
  if (!canWrite(newDir)) return stop('the new folder is read-only');
  cleanLeftovers(newDir);
  const done = [];
  const gone = (e) => e && e.code === 'ENOENT';
  const drop = (f) => { try { fs.unlinkSync(f); } catch (e) { if (!gone(e)) throw e; } }; // ENOENT: a peer process moved it first: it is done
  for (const name of names) {
    const src = path.join(oldDir, name);
    try {
      let bytes;
      try { bytes = fs.readFileSync(src); } catch (e) { if (gone(e)) continue; throw e; } // NB-15: a peer process moved it already: nothing to report
      let target = name; let renamedFrom = null; let moved = false;
      for (let attempt = 0; attempt < 50 && !moved; attempt++) {
        const dest = path.join(newDir, target);
        if (fs.existsSync(dest)) {
          if (fs.readFileSync(dest).equals(bytes)) { drop(src); res.moved.push(renamedFrom || name); done.push(target); moved = true; break; } // already there, identical
          const stem = name.slice(0, -RECORD_SUFFIX.length);
          let n = 1; target = `${stem}.from-willgt${RECORD_SUFFIX}`;
          while (fs.existsSync(path.join(newDir, target))) target = `${stem}.from-willgt-${++n}${RECORD_SUFFIX}`;
          renamedFrom = name; continue;
        }
        try { copyAtomic(src, newDir, target, bytes); } catch (e) {
          if (e.code === 'EEXIST') continue; // a peer wrote this name between the check and the link: it is kept, look again
          if (gone(e)) { moved = true; break; } // the source vanished under the copy: a peer moved it
          throw e;
        }
        drop(src); // the old file goes only after the copy is in place
        if (renamedFrom) res.renamed.push({ from: renamedFrom, to: target }); else res.moved.push(name);
        done.push(target); moved = true;
      }
      if (!moved) throw Object.assign(new Error('too many name collisions'), { code: 'ECOLLISION' });
    } catch (e) {
      res.refused = `a record could not be moved (${e.code || e.message})`;
      res.lines.push(`Not every reuse record could be moved from ${OLD_DECISIONS_DIR.split(path.sep).join('/')}/ to ${DECISIONS_DIR.split(path.sep).join('/')}/ (${res.refused}); the ones left are still read from the old folder. No record was lost.`);
      break;
    }
  }
  if (done.length) {
    // the note exists only when EVERY old record was moved: its existence is what tells the guard and the reader that the old folder is finished
    if (!res.refused) { try { fs.appendFileSync(path.join(newDir, MARKER), `moved from .willgt/decisions: ${done.join(', ')}\n`); } catch { /* the note is a courtesy */ } }
    res.lines.unshift(`Moved ${done.length} reuse record${done.length === 1 ? '' : 's'} from .willgt/decisions/ to .never-twice/decisions/ (${done.join(', ')}); the files are byte for byte the same.`);
    for (const r of res.renamed) res.lines.push(`${r.from} already existed in .never-twice/decisions/ and was kept; the older one was saved as ${r.to}.`);
  }
  return res;
}
