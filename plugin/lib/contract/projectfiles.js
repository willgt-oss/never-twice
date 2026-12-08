// The files NeverTwice keeps in a PROJECT, all under `<project>/.never-twice/` (nothing named `.willgt` is created any more):
//   .never-twice/decisions/<feature>.reuse.yaml   the reuse records (see reuserecord/folders.js)
//   .never-twice/project-settings.json            { "reuse_guard": "report" | "enforce" }   (NOT the home file ~/.never-twice/settings.json)
//   .never-twice/packages/<package>/              the files of a shelf package placed by `get`
// Older projects have `.willgt/never-twice.json` and `.willgt/packages/`. The settings file is READ from both places (the new one wins) and
// moved once, like the records; packages already placed are NEVER moved (they are the person's own copies).
// Local only: fs and path.
import fs from 'node:fs';
import path from 'node:path';
import { migrateDecisions, firstLink, insideProject, cleanLeftovers } from '../reuserecord/folders.js';

export const SETTINGS_REL = path.join('.never-twice', 'project-settings.json');
export const OLD_SETTINGS_REL = path.join('.willgt', 'never-twice.json');
export const SETTINGS_MARKER = path.join('.never-twice', '.migrated-settings-from-willgt');
export const PACKAGES_REL = path.join('.never-twice', 'packages');
export const OLD_PACKAGES_REL = path.join('.willgt', 'packages');
const MAX_BYTES = 256 * 1024;
const slash = (p) => p.split(path.sep).join('/');

const readIf = (file) => { try { if (fs.statSync(file).size > MAX_BYTES) return null; return fs.readFileSync(file); } catch { return null; } };
// a settings file is read only when it stays inside the project once every link is followed
const readInside = (projectDir, file) => (insideProject(projectDir, file) ? readIf(file) : null);

/** The settings text of a project: { bytes, file, legacy, note }. The new file wins; when both exist and differ, `note` says so (one plain line). */
export function settingsMigrated(projectDir) { try { return fs.statSync(path.join(projectDir, SETTINGS_MARKER)).isFile(); } catch { return false; } }
export function readSettings(projectDir) {
  const fresh = readInside(projectDir, path.join(projectDir, SETTINGS_REL));
  // once the settings were moved, an old file that is still (or newly) there is never read: it could not weaken the guard
  const old = settingsMigrated(projectDir) ? null : readInside(projectDir, path.join(projectDir, OLD_SETTINGS_REL));
  if (fresh) return { bytes: fresh, file: path.join(projectDir, SETTINGS_REL), legacy: false, note: old && !old.equals(fresh) ? `Both ${slash(SETTINGS_REL)} and the old ${slash(OLD_SETTINGS_REL)} exist and differ: ${slash(SETTINGS_REL)} is used.` : null };
  if (old) return { bytes: old, file: path.join(projectDir, OLD_SETTINGS_REL), legacy: true, note: null };
  return { bytes: null, file: null, legacy: false, note: null };
}

function canWrite(dir) { try { fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK); return true; } catch { return false; } }

/**
 * Move the project settings file from `.willgt/never-twice.json` to `.never-twice/project-settings.json`, once.
 * Copy, check the bytes, remove the old file only when it held nothing but `reuse_guard`; otherwise only the NeverTwice key is copied and the
 * old file stays. An existing new file is kept: the old one is saved next to it as project-settings.from-willgt.json.
 * @returns {{ moved: boolean, refused: string|null, lines: string[] }}
 */
export function migrateSettings(projectDir) {
  const res = { moved: false, refused: null, lines: [] };
  if (!projectDir) return res;
  const oldFile = path.join(projectDir, OLD_SETTINGS_REL);
  const newFile = path.join(projectDir, SETTINGS_REL);
  if (settingsMigrated(projectDir)) return res; // done: the old file, if any, is nobody's setting
  let oldBytes;
  try { if (!fs.statSync(oldFile).isFile()) return res; oldBytes = fs.readFileSync(oldFile); } catch { return res; }
  const stop = (why) => { res.refused = why; res.lines.push(`Your project settings are still in ${slash(OLD_SETTINGS_REL)} and are read from there: they could not be moved to ${slash(SETTINGS_REL)} (${why}). Nothing was changed.`); return res; };
  let parsed = null;
  try { parsed = JSON.parse(oldBytes.toString('utf8')); } catch { /* not JSON: left as it is */ }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return stop('the old file is not a JSON object');
  const ours = Object.keys(parsed).every((k) => k === 'reuse_guard');
  // a link on the way (the folders, or the file itself) is never followed to copy or delete anything
  for (const rel of [OLD_SETTINGS_REL, SETTINGS_REL]) { const link = firstLink(projectDir, rel); if (link) return stop(`${link} is a link, and settings are never moved through a link`); }
  const oldDir = path.dirname(oldFile); const newDir = path.dirname(newFile);
  if (ours && !canWrite(oldDir)) return stop('the old folder is read-only');
  try { fs.mkdirSync(newDir, { recursive: true }); } catch (e) { return stop(`the new folder cannot be created: ${e.code || e.message}`); }
  if (!canWrite(newDir)) return stop('the new folder is read-only');
  try {
    let target = newFile; let kept = false;
    const content = ours ? oldBytes : Buffer.from(`${JSON.stringify({ reuse_guard: parsed.reuse_guard }, null, 2)}\n`, 'utf8');
    if (parsed.reuse_guard === undefined && !ours) return res; // nothing of ours in it
    if (fs.existsSync(newFile)) {
      if (fs.readFileSync(newFile).equals(content)) { if (ours) fs.unlinkSync(oldFile); res.moved = ours; return res; }
      let n = 1; target = path.join(newDir, 'project-settings.from-willgt.json');
      while (fs.existsSync(target)) target = path.join(newDir, `project-settings.from-willgt-${++n}.json`);
      kept = true;
    }
    cleanLeftovers(newDir);
    // written under a temporary name, checked and flushed, then renamed: a half-written file is never the active settings file
    const tmp = path.join(newDir, `.${path.basename(target)}.tmp-${process.pid}`);
    try {
      fs.writeFileSync(tmp, content, { flag: 'wx' });
      if (!fs.readFileSync(tmp).equals(content)) throw new Error('the copy differs from the original');
      const fd = fs.openSync(tmp, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, target);
    } catch (e) { try { fs.unlinkSync(tmp); } catch { /* nothing to remove */ } throw e; }
    if (ours) fs.unlinkSync(oldFile); // the old file goes only after the rename
    fs.appendFileSync(path.join(projectDir, SETTINGS_MARKER), `moved from .willgt/never-twice.json: ${path.basename(target)}\n`);
    res.moved = true;
    res.lines.push(ours
      ? `Moved your project settings from ${slash(OLD_SETTINGS_REL)} to ${slash(SETTINGS_REL)}${kept ? ` (the file there already existed and was kept; the old one was saved as ${path.basename(target)})` : ''}; the content is byte for byte the same.`
      : `Copied the reuse_guard setting from ${slash(OLD_SETTINGS_REL)} to ${slash(SETTINGS_REL)}; the old file also holds other settings, so it stays as it is.`);
  } catch (e) {
    res.refused = `the settings could not be moved (${e.code || e.message})`;
    res.lines.push(`Your project settings could not be moved to ${slash(SETTINGS_REL)} (${res.refused}); they are still read from ${slash(OLD_SETTINGS_REL)}. Nothing was lost.`);
  }
  return res;
}

/** The one-time move of everything NeverTwice keeps in a project: the records and the settings file. Placed packages are never moved. */
export function migrateProject(projectDir) {
  const rec = migrateDecisions(projectDir);
  const set = migrateSettings(projectDir);
  return { records: rec, settings: set, lines: [...rec.lines, ...set.lines] };
}
