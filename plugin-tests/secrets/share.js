import { main as shareMain } from '../../plugin/lib/receipt/cli.js';

/** The text the share command prints for the last receipt of a session (without its first two lines). */
export function share(s) {
  const r = shareMain(['--from-command'], { env: s.env });
  return r.out.split('\n').slice(2).join('\n');
}
