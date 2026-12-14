<h1 align="center">Review Assist</h1>

<p align="center">
  <strong>Review AI-written code as fast as agents write it.</strong><br>
  Turn a coding agent's session into a guided, verifiable pull-request review.
</p>

<p align="center">
  <a href="https://github.com/uditk2/review-assist"><img src="https://img.shields.io/github/stars/uditk2/review-assist?style=flat&logo=github&label=stars" alt="GitHub stars"></a>
  <a href="https://www.npmjs.com/package/review-assist-mcp"><img src="https://img.shields.io/npm/dm/review-assist-mcp?style=flat&logo=npm&label=npm%20downloads%2Fmonth" alt="npm downloads per month"></a>
  <a href="https://www.npmjs.com/package/review-assist-mcp"><img src="https://img.shields.io/npm/v/review-assist-mcp?style=flat&logo=npm&label=release" alt="Latest npm release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/uditk2/review-assist?style=flat" alt="Apache-2.0 license"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#update">Update</a> ·
  <a href="#uninstall">Uninstall</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#developing">Developing</a> ·
  <a href="#contributing">Contributing</a>
</p>

<p align="center">
  <img src="docs/walkthrough.gif" alt="Guided review walkthrough: overview, assumptions, anchored diff stops, verification" width="820">
</p>

---

AI agents write code faster than anyone can read diffs. The context that makes
review fast (what was asked, what was assumed, what was tried and abandoned, what was
tested) is thrown away the moment the PR opens. Review Assist captures it at the source:
an agent's session becomes an **Intent Document**, a validator proves it actually covers
the diff, and a GitHub App renders it as a guided review on top of the pull request.

Fully open source, self-hostable, and **stores none of your code**. Your session
transcript never leaves your machine. The app has no database: it reads the document and
diff from GitHub per request with the reviewer's own token, keeps them in memory for the
length of that request, and serves them `private, no-store` to a viewer that renders in
the reviewer's browser. Nothing is written down, but your code does pass through the
service in transit. If that matters to you, [self-host it](docs/SELF_HOSTING.md).

## Install

Two one-time installs: the MCP server on the developer's side, the GitHub App on the repo's.

**1. Register the MCP server with your agent** (so it can author Intent Documents).
Claude Code and Codex keep separate configs, so registering with one does not register
with the other. Run the section(s) you use.

### Claude Code

```bash
claude mcp add -s user review-assist -- npx -y review-assist-mcp
```

Or install it as a plugin, which ships the server and both review agents together, so
nothing is written to `~/.claude/agents`:

```
/plugin install review-assist --marketplace uditk2/review-assist
```

(On Claude Code before 2.1.275: `claude plugin marketplace add uditk2/review-assist`, then
`claude plugin install review-assist@review-assist`.)

Use one or the other, not both. The [plugin's README](plugins/review-assist/README.md) lists
everything it reads and writes.

The CLI and the VS Code extension share this one `-s user` config, but only when the
extension inherits your shell's `PATH` (launched via `code .`, not the Dock). Launched
from the Dock, GUI apps on macOS get just `/usr/bin:/bin:/usr/sbin:/sbin`, so `npx`
isn't found and the server shows *not connected* with no error. Register without `npx`
instead:

```bash
npm install -g review-assist-mcp
claude mcp add -s user review-assist -- "$(which node)" "$(npm root -g)/review-assist-mcp/dist/index.js"
```

### Codex

```bash
codex mcp add review-assist -- npx -y review-assist-mcp
```

Shared with the IDE extension (`~/.codex/config.toml`) under the same `code .` caveat as
above. Dock-launched VS Code:

```bash
npm install -g review-assist-mcp
codex mcp add review-assist -- "$(which node)" "$(npm root -g)/review-assist-mcp/dist/index.js"
```

(Skip `npm install -g` if you already ran it for Claude Code. One global install
serves both extensions; each still needs its own `mcp add`.)

Claude desktop app (one click, no terminal):
[download the `.mcpb`](https://github.com/uditk2/review-assist/releases/latest/download/review-assist-mcp.mcpb)
and open it.

**2. [Install the GitHub App →](https://github.com/apps/review-assist-guided-review)**

One click. Read-only code + PR comments, no workflow files. It adds the automatic
check on every PR, the summary comment, and the guided-review viewer.

## Update

Only relevant if you used the global-install form above (`npm install -g`). `npx -y`
resolves to the latest release on every launch by itself.

```bash
npm install -g review-assist-mcp@latest
```

Restart your agent afterward so it respawns the server process.

## Uninstall

```bash
claude mcp remove -s user review-assist    # or: codex mcp remove review-assist
npm uninstall -g review-assist-mcp         # only if you used the global-install form
rm -rf ~/.review-assist                    # consent decisions and local run state
```

## How it works

<p align="center">
  <img src="docs/how-it-works.svg" alt="How it works, in three steps. 1 Code, on your machine: your agent writes the change and an Intent Document that explains it (the ask, the assumptions, a tour of the diff), committed alongside the code; the transcript never leaves the machine. 2 Validate: before the document is written, the local validator checks schema, coverage, staleness, cross-references and likely secrets; on the pull request, the GitHub App recounts coverage, reports it such as 5 of 5 changes explained, and posts an Open guided review link, with no code stored. 3 Review, in the reviewer's browser: read what was verified and the open assumptions first, then take the anchored tour; mark each item accepted, a question for the author, or blocking, and approve or request changes; the verdict and your notes post to the pull request as you, and merging stays on GitHub." width="620">
</p>

### Teaching it your repository's questions

The reviewer asks a baseline set that is the same everywhere. What is true only in your
repository goes in a `.reviewer/` folder at its root: an invariant a past incident bought,
a change that must travel with its migration, a directory whose churn is never incidental.

```
.reviewer/
  README.md        # the house rules
  verification.md  # what "verified" means here, per area
```

Markdown, committed with the code, reviewed like anything else. The reviewer reads the
folder after the diff and before its first question, so what you write there lands in round
one. It adds questions and sharpens the ones the diff provoked; it cannot add a schema
field or relax a check, which are code, and it is framed as reference material so it
should not excuse the interview (that part is prompt framing, not enforcement). Most
repositories need none, and an absent folder changes nothing. This repo has
[its own](.reviewer/README.md).

## Architecture

<p align="center">
  <a href="docs/architecture.svg">
    <img src="docs/architecture.svg" alt="Container-level topology: three systems and two external actors. The developer machine runs the coding agent and the MCP server and writes the Intent Document, with the transcript staying local. GitHub holds the pull request, the committed document, the automation output and the reviewer's comments and verdict. The Review Assist Application receives pull_request events on its webhook, posts the check run, summary and PR-description block as its bot identity, and serves the guided review, reading and writing GitHub as the signed-in reviewer." width="820">
  </a>
</p>

Three systems and two external actors. Your machine produces the change and its Intent
Document; the session transcript never leaves it. GitHub holds the pull request and every
durable piece of review state. The application reacts to `pull_request` events and posts
the check as its bot identity, then serves the guided review, reading and writing GitHub
as the signed-in reviewer.

The two-agent distillation (author and reviewer as separate role-locked contexts, and the
tools each one may reach) is a component-level view, kept in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) along with the full route list.

## Developing

| Path | Component |
|---|---|
| [`packages/schema`](packages/schema) | The format: JSON Schema (draft 2020-12) + TypeScript types |
| [`packages/validator`](packages/validator) | `review-assist` CLI + library: the five checks and the Markdown renderer |
| [`packages/mcp-server`](packages/mcp-server) | MCP server that drives distillation and gatekeeps submissions |
| [`apps/github-app/worker`](apps/github-app/worker) | Stateless Cloudflare Worker: OAuth broker + thin GitHub proxy |
| [`apps/github-app/viewer`](apps/github-app/viewer) | Client-side guided-review viewer |
| [`SPEC.md`](SPEC.md) | The design: the document's six sections and the five checks |

```bash
npm install
npm run build

# Validate and render the example Intent Document
node packages/validator/dist/cli.js validate packages/schema/src/example.json
node packages/validator/dist/cli.js render packages/schema/src/example.json

# Preview the guided viewer with mock data → http://localhost:8787/#acme/checkout-service/pull/42
node scripts/mockserver.mjs

# Tests
npx vitest run
```

Architecture and internals: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Contributing

Issues and pull requests are welcome. If the guided review reads wrong on one of your
pull requests, [open an issue](https://github.com/uditk2/review-assist/issues) with the
Intent Document and the diff that produced it. That pair is usually enough to reproduce.
Proposals to change the format itself are worth raising as an issue first, since a
change to [`SPEC.md`](SPEC.md) ripples through the validator, the viewer, and every document
already committed.

Before opening a pull request, run the checks under [Developing](#developing); CI runs the
same build, typecheck, tests, and example validation.

## License

[Apache-2.0](LICENSE).
