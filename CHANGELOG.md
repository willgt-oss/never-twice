# Changelog

## 0.1.0

The first public release of NeverTwice, a free plugin for Claude Code that checks your own past work and a free shelf before you build something again.

- Nine commands: `setup`, `refresh`, `choose`, `get`, `prepare`, `override`, `share`, `optin` and `receipt`. Eight of the nine are blocked for your AI; `/never-twice:receipt` only shows the last receipt.
- A check at the start of a feature: it searches the folders you set up, shows what already exists, and you choose to reuse, adapt or build new.
- A reuse record for each feature and an estimated receipt when you finish.
- The free shelf of spec packages, with one starter package, and a tool to prepare your own.
- Runs on your machine with Node 14.17 or newer. No account, no analytics; sharing is off and nothing is sent.
- Claude Code only. Apache-2.0.
