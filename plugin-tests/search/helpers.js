import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE = path.join(here, 'fixtures', 'proj');

const made = [];
let hooked = false;

/** A temp folder that is removed when the test process exits (tests leave nothing behind). */
export function tmpDir(label = 'nt') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `${label}-`));
  made.push(d);
  if (!hooked) {
    hooked = true;
    process.on('exit', () => {
      for (const x of made) fs.rmSync(x, { recursive: true, force: true });
    });
  }
  return d;
}

export function write(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

/** Replace every network entry point with a counter. Returns { calls, restore }. */
export function stubNetwork() {
  const calls = [];
  const saved = {
    fetch: globalThis.fetch,
    hr: http.request, hg: http.get, sr: https.request, sg: https.get, nc: net.connect, ncr: net.createConnection,
  };
  const trap = (name) => (...a) => {
    calls.push(name);
    throw new Error(`network call attempted: ${name}`);
  };
  globalThis.fetch = trap('fetch');
  http.request = trap('http.request');
  http.get = trap('http.get');
  https.request = trap('https.request');
  https.get = trap('https.get');
  net.connect = trap('net.connect');
  net.createConnection = trap('net.createConnection');
  return {
    calls,
    restore() {
      globalThis.fetch = saved.fetch;
      http.request = saved.hr; http.get = saved.hg; https.request = saved.sr; https.get = saved.sg;
      net.connect = saved.nc; net.createConnection = saved.ncr;
    },
  };
}
