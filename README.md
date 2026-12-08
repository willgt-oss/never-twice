# NeverTwice

**Before your AI builds it, check if it already exists.**

Created by WillGT.

NeverTwice is a free plugin for [Claude Code](https://claude.com/claude-code). When you start a new feature, it checks your own past work and a free shelf of tested pieces, shows you what already exists, and lets **you** choose: reuse it, adapt it, or build it new. It then shows what you saved.

Everything runs on your machine, with your own AI. No account. Nothing about you is sent anywhere (see [PRIVACY.md](PRIVACY.md)).

> **Status: early.** The check, your choice, the reuse record, the receipt and the local counters work. The free shelf has one piece so far. The plugin is in this repository, there is a page at <https://willgt-oss.github.io/never-twice/>, and the free shelf is the repository <https://github.com/willgt-oss/never-twice-shelf>.

---

## What it is for

AIs rebuild things that already exist: in your own projects, or in a tested piece someone shared. Every rebuild costs tokens, time and new bugs. NeverTwice puts one step in front of that.

```mermaid
flowchart LR
    A["You: 'build a retry<br/>for failed API calls'"] --> B{"NeverTwice check<br/>(runs first)"}
    B -->|"finds something"| C["Shows what exists:<br/>your past work + free shelf<br/>what it does, tested?, licence"]
    B -->|"nothing found"| D["Says: nothing exists<br/>→ build new"]
    C --> E{"YOU choose<br/>(only you can type it)"}
    D --> E
    E -->|reuse| F["Your AI uses what exists"]
    E -->|adapt| G["Your AI starts from it"]
    E -->|build new| H["Your AI builds from scratch"]
    F --> I["Feature done:<br/>record + savings receipt"]
    G --> I
    H --> I
```

## How your AI gets better with it

The AI itself does not change. **What it is given changes.** Without NeverTwice, every feature starts from an empty page. With it, every feature starts from what you already built.

```mermaid
flowchart TB
    subgraph without ["Without NeverTwice"]
      W1["Feature request"] --> W2["AI writes it from scratch"] --> W3["Tokens spent, new code to test"]
    end
    subgraph with ["With NeverTwice"]
      N1["Feature request"] --> N2["Check: what already exists?"]
      N2 --> N3["AI builds on a tested piece<br/>or builds new, knowing why"]
      N3 --> N4["Reuse record saved<br/>(what existed, what you chose)"]
      N4 -->|"next feature finds it"| N2
    end
```

| | Without | With NeverTwice |
|---|---|---|
| Starting point | An empty page | Your own history + the free shelf |
| Who decides to reuse | The AI, or nobody | **You**, with the facts in front of you |
| Memory between features | None | A small record per feature, in your project |
| Proof it paid off | None | A savings receipt (an **estimate**, labelled as one) |
| The more you build | Same cost each time | The history grows, and checks find more |

---

## Install

You need [Claude Code](https://claude.com/claude-code) and **Node 22 or newer** (the plugin's scripts run on Node; if it is missing, the plugin tells you). On Node below 22 NeverTwice turns itself off with one message per session, and the check does not run. Most tool calls go through. It stops your AI from writing to the records or settings files only when the call names their path in plain text; a command that builds the path another way is not stopped. A Bash call that names those paths is stopped even when it only reads them; the Read, Grep and Glob tools are not stopped.

In Claude Code, from any project:

```
/plugin marketplace add willgt-oss/never-twice
/plugin install never-twice@never-twice
/reload-plugins
```

Or in one line:

```
/plugin install never-twice --marketplace willgt-oss/never-twice
```

To try a copy of this repository on your own machine instead, give the folder: `/plugin marketplace add /path/to/never-twice`.

Read [PRIVACY.md](PRIVACY.md) for what the plugin reads, writes and sends, and [SECURITY.md](SECURITY.md) to report a security problem.

## Use it (five minutes)

1. **Get the free shelf list** (optional, once): `/never-twice:refresh`. With no address it reads the default shelf: the `index.json` of the separate public repository `willgt-oss/never-twice-shelf`. The shelf address is one setting in the plugin (`lib/shelf/defaults.js`). To use another shelf, give its address: `/never-twice:refresh <url or path of an index.json file>` (a file, not a folder); an address you give is remembered. A refresh requests the shelf index file only, never a package folder; `get` then fetches the files of one package from the folder next to that index. Only the shelf refresh and `get` (which fetches one package you ask for) use the network, and only when you type them.
2. **Start a feature as you normally would.** Tell your AI what you want to build and ask it to follow the NeverTwice skill:
   > I am starting a new feature: retry failed API calls with exponential backoff. Follow the NeverTwice skill.
3. **First time only:** type `/never-twice:setup` yourself. It saves the current project folder (or the folder you give it) as the place to search, shows exactly what it will read, and asks for nothing else. Your AI cannot run it.
4. **Read the check.** You see what exists in your own work and on the free shelf: what it does, whether it is tested, who made it, its licence, and what building it again would cost.
5. **Choose, yourself:**
   ```
   /never-twice:choose reuse 1     # use hit 1 as it is
   /never-twice:choose adapt 1     # start from hit 1
   /never-twice:choose build       # nothing fits: build new
   ```
   Only you can type this. The AI is blocked from choosing for you.
6. **Build the feature,** then tell your AI it is done. NeverTwice closes the record and prints your **savings receipt**.

## The commands

| Command | What it does | Who can run it |
|---|---|---|
| (the skill) check | Searches your past work and the free shelf, prints what exists, creates the record with the choice *pending* | Your AI, at the start of a feature |
| `/never-twice:choose` | Records **your** choice: reuse, adapt or build new | **You only** |
| `/never-twice:setup` | Chooses which folder NeverTwice reads for your past work, and shows what it will read | **You only** |
| `/never-twice:refresh` | Updates the local copy of the free shelf list (uses the network) | **You only** |
| `/never-twice:get` | Fetches ONE package of the free shelf (uses the network), checks it, and places it in your project | **You only** |
| `/never-twice:prepare` | Prepares a spec package for the shelf: scans it, checks it, shows the result; publishes nothing | **You only** |
| `/never-twice:override` | Lets a feature go ahead without the check; you give the reason, and it is written into the record | **You only** |
| `/never-twice:receipt` | Shows your last savings receipt again (read-only) | You or your AI: it only shows the last receipt |
| `/never-twice:share` | Prints a text of your receipt that you can share (no file names, paths or code) | **You only** |
| `/never-twice:optin` | Turns on sharing of anonymous counters; off by default; shows exactly what would be sent | **You only** |
| (the skill) end | Finishes the feature: closes the record, prints the receipt | Your AI, after you chose |

Eight of the nine commands are blocked for your AI; `/never-twice:receipt` only shows the last receipt.

## What it keeps on your machine

- **A search index** of the folders you pointed it at (secret-looking files are never read).
- **A reuse record per feature:** `.never-twice/decisions/<feature>.reuse.yaml` in your project. It says what existed, what you chose, and when. You can commit it with your code. Records from an older `.willgt/decisions/` are read, and moved here once, byte for byte.
- **Your receipts and four local counters** (checks that found something, finds you reused, return visits within a week, modules you prepared to publish).
- **A local copy of the free shelf list.**

Nothing about you leaves your machine. The only network use is `/never-twice:refresh` and `/never-twice:get`, which read files from the shelf when you type them. Sharing is opt-in and off by default, and in this version nothing is sent even when it is on: it only shows you the exact text. Details: [PRIVACY.md](PRIVACY.md).

## Honest limits

- **Search is by words, not meaning.** If your old code never uses the words you ask for, it will not be found. Give your AI two to four key nouns.
- **The guard is a text check, not a guarantee.** It refuses the obvious ways for your AI to choose for you (the person-only commands also need a one-time proof that you typed them), but a program the AI writes and runs, or a command it hides in an encoding, can get past it. The record is a file you can read; review it before you rely on it. In a project whose old records (`.willgt/decisions/*.reuse.yaml`) or old setting file (`.willgt/never-twice.json`) have not been moved yet, a shell command that names `.willgt` and is not a plain read is blocked until the first NeverTwice run moves them (if a move is not possible they stay protected), and some commands that only read a protected name may be refused too: use the Read, Grep and Glob tools or a terminal. The file tools can write other ordinary file names under `.willgt/` (for example `skills.yaml`).
- **The receipt is an estimate,** not a measurement.
- **The free shelf is small** (one piece so far) and grows as people share.
- Tested on macOS, not on Windows or Linux.

Hooks and commands start through one launcher, `sh bin/run.sh <name>`, which only runs the Node scripts of this plugin; nothing else is started except four fixed git calls by prepare.

## Remove it

```
/plugin uninstall never-twice@never-twice
/plugin marketplace remove never-twice
```

The reuse records stay in your projects (they are yours); delete `.never-twice/decisions/*.reuse.yaml` (and an old `.willgt/decisions/*.reuse.yaml`) if you do not want them. The plugin's own data stays in `~/.never-twice`; delete that folder to remove it (see [PRIVACY.md](PRIVACY.md)).

## Using it in your company / forking

Any organization may use or fork this Apache-2.0 tree. Keep the `LICENSE` and `NOTICE` files, and mark each file you changed with a notice that it was changed. To describe where your copy comes from, say "based on NeverTwice by WillGT".

## Collaborate

Want to collaborate or partner? Reach us on GitHub: open an issue at <https://github.com/willgt-oss/never-twice/issues>.

## More

- [`plugin/README.md`](plugin/README.md): how it works inside (index, ranking, record format, the guard).
- Licence: Apache-2.0. Created by WillGT.
