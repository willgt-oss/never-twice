'use strict';
// Node version check for the launcher (run.sh runs it first, by its literal path). Plain CommonJS so that it also runs on a Node
// that cannot read the plugin's own scripts. Usage: node node-check.cjs <subcommand>. Exit 0 when Node is 22 or newer; otherwise
// it prints the one-line message (the guard prints it on stderr, the prompt hook prints nothing) and exits 2 for the guard and 1 for the rest.
var v = process.versions.node.split('.').map(Number);
if (v[0] < 22) {
  var msg = 'NeverTwice needs Node 22 or newer: install it from nodejs.org';
  var name = process.argv[2];
  if (name === 'deny-choose') process.stderr.write(msg + '\n');
  else if (name !== 'issue-nonce') console.log(msg);
  process.exit(name === 'deny-choose' ? 2 : 1);
}
