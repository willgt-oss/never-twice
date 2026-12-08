// One measured step in its own process, so peak memory is per step and search time includes a cold load,
// like a real check (a new process each time).
//   node plugin-tests/scale/child.js build  <corpusDir> <dataDir>
//   node plugin-tests/scale/child.js search <dataDir> "<query>"
import { buildIndex, search } from '../../plugin/lib/search/index.js';

const [mode, a, b] = process.argv.slice(2);
const t0 = process.hrtime.bigint();
const ms = () => Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10;
const mb = (n) => Math.round(n / (1024 * 1024));

function peakRssMB() {
  // resourceUsage().maxRSS is kilobytes in Node's docs; cross-check against rss so a unit mix-up shows up
  const kb = process.resourceUsage().maxRSS;
  const rss = process.memoryUsage().rss;
  const asKB = (kb * 1024) / (1024 * 1024);
  return Math.max(Math.round(asKB), mb(rss));
}

if (mode === 'build') {
  const { stats } = buildIndex({ folders: [a], dataDir: b });
  console.log(JSON.stringify({ mode, ms: ms(), peakRssMB: peakRssMB(), stats }));
} else if (mode === 'search') {
  const res = search(b, { dataDir: a });
  console.log(JSON.stringify({ mode, ms: ms(), peakRssMB: peakRssMB(), top: res.slice(0, 5).map((r) => ({ kind: r.kind, path: r.path })), total: res.length }));
} else {
  console.error('usage: child.js build <corpus> <data> | search <data> "<query>"');
  process.exit(2);
}
