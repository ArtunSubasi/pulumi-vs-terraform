# Terraform vs. Pulumi: 100% Code, 0% Slides

Demo repository for a 45-minute talk. Every showcase is a self-contained project, once in
Terraform (HCL) and once in Pulumi (TypeScript), so a failure can't cascade and you can
jump to any of them. Everything runs offline with local state. No cloud account needed
(yet: AWS comes in Phase 2, see [`PLAN.md`](PLAN.md)).

- **Talk on one page:** [`CHEATSHEET.md`](CHEATSHEET.md)
- **Plan, decisions, status:** [`PLAN.md`](PLAN.md)
- **Verified OpenTofu/Terraform feature claims:** [`docs/feature-claims.md`](docs/feature-claims.md)

## Showcases

| # | Showcase | Min | |
|---|---|---|---|
| 01 | [Bootstrap](01-bootstrap/) | 3 | core |
| 02 | [Hello world + apply workflow](02-hello-world/) | 4 | core |
| 03 | [State + refresh](03-state-refresh/) | 4 | core |
| 04 | [Abstraction & complexity](04-abstraction/) | 7 | core |
| 05 | [Environments](05-environments/) | 4 | core |
| 06 | [Secrets](06-secrets/) (+ OpenTofu state encryption) | 4 | core |
| 07 | [Cloud encryption](07-cloud-encryption/) (Pulumi + OpenTofu with AWS KMS) | 3 | core, needs AWS |
| 08 | [Testing](08-testing/) | 5 | core |
| 09–13 | Remote backend, drift deep-dive, providers & licensing, refactoring, ESC/Automation API | — | backup, see `PLAN.md` |

Each showcase looks like this:

```
NN-topic/
  README.md          goal, time budget, commands for both tools, talking points, OpenTofu notes
  terraform/final/   ready to run: prep, fallback, cheat sheet
  terraform/live/    the same with gaps marked  # LIVE: <hint>
  pulumi/final/
  pulumi/live/       gaps marked  // LIVE: <hint>
```

`make diff` shows exactly what gets typed live (target: 5–10 lines per tool and showcase).

## Prerequisites

Tested with:

| Tool | Version |
|---|---|
| Terraform | 1.17.0 (code requires ≥ 1.11) |
| OpenTofu (optional, for the "good to know" parts) | 1.13.2 |
| Pulumi CLI | 3.271.0 |
| Node.js / npm | 24.x / 11.x |
| GNU make, bash, git | any recent |

IDE: JetBrains IntelliJ IDEA Ultimate with the **Terraform and HCL** plugin. TypeScript /
Node.js support is bundled in Ultimate. Open the repo root as the project. Each Pulumi
project has its own `tsconfig.json` and `node_modules/`.

## Usage

```bash
make prep          # once, with network: provider mirror, npm deps, Pulumi plugins + template
source scripts/env.sh   # in every demo terminal: offline provider mirror, quiet Pulumi
make check         # rehearse: apply + test + destroy every final/ (needs a clean state)
make reset         # wipe all state, .terraform/, workspaces, stacks, generated files
make reset-live    # reset + restore every live/ dir (throws away what was typed)
make check ONLY="02 05"   # any target can be limited to some showcases
```

**Before going on stage:** `make reset-live && make prep && make check && make reset`, then
`source scripts/env.sh` in each terminal. After that, nothing needs the network.

### Opening banner

Instead of a title slide, the talk opens with an animated retro ASCII version of the event
banner: a fake "loading slides… 0%" intro, then the skyline with a waving checkered flag,
"IT-TAGE 2026" and the talk title. Plain Node.js, no dependencies.

It loops by default, so it can run for a few minutes before the start: after the banner
has been shown for 30 seconds, it starts over with the intro (same as pressing `r`).

```bash
node banner.mjs                    # intro, banner for 30 s, repeat
node banner.mjs --loop-in-sec 60   # show the banner for 60 s before repeating
node banner.mjs --no-loop          # play once, then keep showing the banner
node banner.mjs --no-intro         # start straight at the banner (still loops)
node banner.mjs --frame 20         # print one still frame (no colors) and exit
```

Keys: `Space` skips the intro, `r` restarts, `q` quits.

- **Terminal size:** at least **68×27** characters, otherwise it shows a "too small" hint.
  Check this with the font size you'll use on the projector.
- **Truecolor** (24-bit) terminal required: iTerm2, Windows Terminal, Ghostty, Kitty,
  WezTerm, the IntelliJ / VS Code terminal. macOS Terminal.app only from macOS 26.
- A monospace font with box-drawing and block characters (`█ ▀ ▪ ┌ │`) is assumed; any
  common coding font has them.

### Pulumi passphrase

Pulumi encrypts secrets with a per-stack key, and with the local file backend that key
comes from a passphrase. It is **never committed**. Enter it when prompted, or set it in your
own shell:

```bash
export PULUMI_CONFIG_PASSPHRASE='...'   # your own value, not stored anywhere in this repo
```

`make check` generates a random one for its own run if none is set. Every stack it creates
is removed again.

As a consequence, no stack file containing an `encryptionsalt` or `secure:` value is
committed. Plain stack config (05) is committed. Stacks and secrets are created with the
commands in each README, and `make reset` puts committed stack files back to their
salt-free version.

### Where state lives

- **Terraform:** `terraform.tfstate` next to the code (`terraform.tfstate.d/` for workspaces).
- **Pulumi:** `.pulumi-state/` next to the code. Every `Pulumi.yaml` sets
  `backend: url: file://./.pulumi-state`, so no `pulumi login` is needed.

All of it is git-ignored, as are `.terraform/`, `node_modules/`, `sdks/` (generated by
`pulumi install` from `packages:` in `Pulumi.yaml`), `out/` (files the demos write) and
`.cache/` (the provider mirror).

## Repository conventions

- `.terraform.lock.hcl` (hashes for linux/darwin/windows × amd64/arm64) and
  `package-lock.json` are committed.
- Terraform code is plain Terraform. OpenTofu-only features live in `*.tofu` files in a
  separate `opentofu/` dir (Terraform ignores `*.tofu`).
- Neutral tone: the code shows the trade-offs. Verdicts are given verbally, not in the code.
