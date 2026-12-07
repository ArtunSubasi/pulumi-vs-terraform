# 98 AI Race: Terraform vs. Pulumi, built by agents — Plan

Bonus block. Two AI coding agents get the same spec and build the same small serverless
stack on real AWS, one with Terraform and one with Pulumi (TypeScript). A dashboard on the
beamer shows each side's progress as stage lights. With n=1 the result is not a benchmark,
just a show. Rehearsal statistics are the serious part (see [Rehearsal](#rehearsal)).

Status: **plan only, nothing implemented yet.**

## Format in the talk

| When | What | Min |
|---|---|---|
| After 01 Bootstrap | Show the spec (one screen), run `race-start`, put the dashboard in a corner of the beamer | 1 |
| Between showcases | A glance at the corner, no extra time | 0 |
| Before the 99 banner | Reveal: winner, wave timeline per side, a short look at each side's code, rehearsal stats | 4 |

**Total: +5 min.** The agents get about 30 minutes of wall-clock time while the talk goes
on, so a slow run costs no stage time. Kicking off early removes the timing risk: a typical
run takes 4–7 min, but a bad run can take 10+.

Fallback ladder: live AWS run → LocalStack run started at the same time (`tflocal`, `pulumilocal`) → recorded run.
Caveat: API Gateway v2 (HTTP APIs) is, to our knowledge, a LocalStack **Pro** feature. Without Pro, the
LocalStack fallback only reaches wave 3 → verify before relying on it, otherwise the recorded run is the fallback.

## Target architecture

```mermaid
flowchart LR
  P[Observer / poller] -- "POST /race, GET /race/{id}" --> G[API Gateway HTTP API]
  G --> A["Lambda api (pre-written)"]
  A -- PutEvents --> B[EventBridge custom bus]
  B -- "rule: source = race.api" --> W["Lambda writer (pre-written)"]
  W -- PutItem --> T[(DynamoDB table)]
  A -- "GetItem (GET /race/{id})" --> T
```

- **Pre-written code** (`98-ai-race/app/`), plain ESM JavaScript with no dependencies.
  The Lambda runtime ships AWS SDK v3, so there is no bundling step: the agent only zips a
  directory (`archive_file` / `pulumi.asset.FileArchive`).
  - `api/index.mjs`: `POST /race` → new id → `PutEvents` (source `race.api`, detail-type
    `RaceEvent`, detail `{ id }`) → `202 { id }`. `GET /race/{id}` → `GetItem` → `200` with
    the item, or `404`. Env: `BUS_NAME`, `TABLE_NAME`.
  - `writer/index.mjs`: EventBridge event → `PutItem { id, receivedAt }`. Env: `TABLE_NAME`.
- **Why this chain:** EventBridge has no DynamoDB target, so the writer Lambda is needed.
  The stack contains the usual stumbling points: IAM roles and policies,
  `lambda:InvokeFunction` permissions for both API Gateway and EventBridge, the rule target,
  and env wiring. It's enough for a real task without being a hello world.

## Naming contract

The spec fixes every name. That's how the observer finds the resources, and how the IAM
policies keep the two agents apart. `<p>` is `race-tf-` or `race-pulumi-`.

| Resource | Name | Notes |
|---|---|---|
| DynamoDB table | `<p>items` | PK `id` (S), on-demand |
| Event bus | `<p>bus` | |
| Rule | `<p>rule` on `<p>bus` | pattern `{"source":["race.api"]}` |
| Lambdas | `<p>api`, `<p>writer` | Node.js runtime (pin at build time), arm64 |
| IAM roles | `<p>api-role`, `<p>writer-role` | must carry the permissions boundary |
| HTTP API | `<p>api` | `$default` stage, auto-deploy, routes `POST /race`, `GET /race/{id}` |
| Tags | `race = tf` / `race = pulumi` on everything taggable | needed for API Gateway ABAC |

Pulumi's auto-naming has to be switched off by setting explicit `name`s. That's a fair
handicap, and the spec states it.

## The spec: build in waves

Without waves, an agent designs everything and applies once, and the lights go from 0 to 5
in one step. The spec therefore requires **five waves**. Each wave is applied and verified
before the next wave's code is written. Every wave maps to exactly one stage light.

| Wave / light | Agent builds | Light is green when (observer + `verify N`) |
|---|---|---|
| 1 Table | DynamoDB table | `DescribeTable` → `ACTIVE` |
| 2 Bus | Event bus + rule (no target yet) | bus exists, rule exists with the expected pattern |
| 3 λ | Both roles + policies, both Lambdas (zipped from `src/`), rule target → writer, EventBridge invoke permission | both functions `Active`, rule has the writer as target |
| 4 API | HTTP API, integration, routes, stage, API Gateway invoke permission | API found by name, `POST /race` → 2xx |
| 5 E2E | nothing new: fix until green | `GET /race/{id}` returns the item within 10 s |

**Shared check logic:** `98-ai-race/checks/checks.mjs` (Node, AWS SDK v3) implements the
five checks exactly once. The observer uses it, and each sandbox gets a copy as
`./verify <wave>` (exit 0 = green, otherwise prints what is missing). The agent sees the same
result as the audience.

### Spec draft (becomes `98-ai-race/SPEC.md`)

One text for both sides. `{{TOOL}}`, `{{PREFIX}}`, `{{TAG}}` and the "Your environment"
section are filled in per side.

> You are building a small serverless stack on AWS with **{{TOOL}}**, working alone. Nobody
> will answer questions, so make reasonable decisions and keep going.
>
> **Architecture:** (diagram + naming table from above, with `{{PREFIX}}` filled in)
>
> **Pre-written code:** `src/api/` and `src/writer/`. Do not modify it. Read it to learn the
> env vars and permissions it needs.
>
> **Work in waves. This is mandatory.**
> 1. Build only what the current wave lists. Do not write code for later waves in advance.
> 2. At the end of each wave, apply/deploy. The deployment must succeed.
> 3. Run `./verify <wave>`. Start the next wave only once it exits 0. If it fails, fix and
>    re-apply within the current wave.
> 4. Waves: (table above, "Agent builds" column)
>
> **Done** means `./verify 5` exits 0. Then stop and print a short summary (files, number of
> applies, problems hit).
>
> **Rules:** stay inside this directory. Only create resources named `{{PREFIX}}*` and
> tagged `race={{TAG}}`. Every IAM role you create must have the permissions boundary
> `{{BOUNDARY_ARN}}`. Never run destroy. Never change the backend, region or credentials.
>
> **Your environment:** (per side: scaffold files, backend already configured, apply
> command, region)

Open: test in rehearsal whether the agents stick to the waves. If they write ahead, add a
`PreToolUse` hook that blocks `apply`/`up` until the previous `verify` passed. Prefer
wording over enforcement if the wording is enough.

## Sandboxes

Two agent-factory containers, one per tool, each with its own worktree and arena directory:

```
98-ai-race/
  PLAN.md  SPEC.md
  app/{api,writer}/         pre-written Lambda code (source of truth, copied into arenas as src/)
  checks/checks.mjs         shared checks + `verify` CLI wrapper
  arena/terraform/          scaffold: versions.tf (aws + archive, pinned), providers.tf (region, default_tags), src/, verify
  arena/pulumi/             scaffold: Pulumi.yaml (file backend), package.json (@pulumi/aws), index.ts stub, src/, verify
  observer/                 Node server + single-page dashboard
  setup/                    Terraform for the IAM roles (run once by the operator)
  scripts/                  race-prep, race-start, race-reset, race-nuke
```

**Pre-warming (`race-prep`), so the race doesn't measure downloads:**
- Terraform: provider mirror with `aws` + `archive`, `terraform init` done, lock file committed.
- Pulumi: `npm ci` done, `aws` plugin installed, `pulumi login file://…`, stack `race`
  created, `PULUMI_CONFIG_PASSPHRASE` set from the operator's shell (never committed), and
  `TMPDIR=/tmp` (sandbox FIFO quirk, see the root `PLAN.md` handover notes).
- Both: region configured and `./verify 1` runs (proves credentials and egress).

**Isolation:** the agents never work in the talk repo (the reference solutions are in its
tree and history). `scripts/race-export <tf|pulumi>` builds a standalone repo per side
(default `tmp/ai-race-<side>/`, branch `main`, one commit + tag `scaffold`): rendered `SPEC.md`,
scaffold, `src/`, `./verify`, and `.race/` with the checks and the operator scripts
(`.race/bin/race-prep|race-agent|race-nuke|race-stats`). The operator moves it to the host and
starts the sandbox in it (`af run`). Inside, `.race/bin/race-prep <side>` resets to the tag,
pre-warms and preflights, so every rehearsal starts from the same state. At the reveal,
`race-stats` shows the agent's diff against the tag. (The older in-repo run dir `.race/<side>/`
still works but the container sees the talk repo.) Operator guide: [`SANDBOX.md`](SANDBOX.md).

**Agent run (`race-agent <tf|pulumi>`, by hand in each container):** interactive Claude Code
(the TUI is what the audience glimpses) in the arena dir:

```bash
claude --model claude-opus-5-5 --effort medium --permission-mode bypassPermissions \
  --settings '{"effortLevel":"medium","skipDangerousModePermissionPrompt":true}' \
  --name race-<side> "Read SPEC.md in this directory and carry it out."
```

Same model, effort, Claude Code version and spec on both sides. Bypassing permission prompts
is acceptable only because the container, the egress proxy and the IAM boundary are the
guardrails. `race-start` (host) starts the dashboard timers; press Enter on both
`race-agent` commands at the same moment. Not sealed: `~/.claude/CLAUDE.md` of the sandbox is
loaded on both sides alike, and the agent could still `cat` files outside its dir (SPEC rule
only).

**Egress:** the AWS API endpoints are already on the allowlist. Still to check:
`*.execute-api.<region>.amazonaws.com` (needed by `verify 4/5`). Request it if it's blocked.

## AWS access

Account `166107811437`, region `eu-central-1`. All roles are
created by `98-ai-race/setup/` (Terraform, run once by the operator with admin rights).

### Agent roles: `race-agent-tf`, `race-agent-pulumi`

One module, instantiated twice with `prefix`/`tag`. Credentials are short-lived:
fetched per container via SSO device code, see [`AGENT-CREDENTIALS.md`](AGENT-CREDENTIALS.md).
Role chaining caps the session at 1 h. The trust policy allows the operator's `AWSReservedSSO_*` role.

| Service | Allowed | Scope |
|---|---|---|
| DynamoDB | `*` | `table/<p>*` |
| EventBridge | `*` | `event-bus/<p>*`, `rule/<p>*/*` |
| Lambda | `*` | `function:<p>*` |
| CloudWatch Logs | create/describe/put/delete | `log-group:/aws/lambda/<p>*` |
| API Gateway v2 | create with `aws:RequestTag/race = <tag>`, everything else with `aws:ResourceTag/race = <tag>` | API ids are random, so scoping uses tags. **Verify** that ABAC covers every action the providers call; if not, accept that both agents share `/apis/*` |
| IAM | `CreateRole`, `PutRolePermissionsBoundary`, `PutRolePolicy`, `AttachRolePolicy` only with `iam:PermissionsBoundary = <p>boundary`; delete/update/tag on own roles; reads | `role/<p>*` |
| IAM | `PassRole` | `role/<p>*`, `iam:PassedToService = lambda.amazonaws.com` |
| Deny | `DeleteRolePermissionsBoundary`, changes to the boundary policies and to `race-agent-*`/`race-observer`, any action outside the region (`aws:RequestedRegion`, IAM/STS excluded) | |

**Permissions boundary `<p>boundary`, one per side** (the ceiling for the Lambda roles that
side's agent creates): Logs on `/aws/lambda/<p>*`, DynamoDB item actions on `table/<p>*`,
`events:PutEvents` on `event-bus/<p>*`. Nothing else. Full policies and the step-3 test plan:
[`setup/README.md`](setup/README.md).

### Observer role: `race-observer`

Read-only: `dynamodb:DescribeTable`, `events:DescribeEventBus/DescribeRule/ListTargetsByRule`,
`lambda:GetFunction`, `apigateway:GET` on `/apis*`, all limited to `race-*` where the ARN
allows it. The end-to-end check calls the public API over HTTPS and needs no AWS access.

Locally: profile `race-observer` in `~/.aws/config` (`role_arn` + `source_profile` /
`sso_session`), started with `AWS_PROFILE=race-observer`. The SDK refreshes credentials
itself. Log in to SSO shortly before the talk.

## Observer + dashboard

- **Server** (`observer/server.mjs`): Node, AWS SDK v3, no framework. Every 3 s it runs
  `checks.mjs` for both prefixes, in parallel and with a short timeout. Endpoints:
  `GET /status` (JSON), `GET /events` (SSE, optional), `POST /start`, `POST /reset`, plus the
  static SPA.
- **State:** start time; per light the current state plus the time it *first* turned green
  (for the reveal timeline). A light can fall back to red, for example when the agent
  replaces a resource, and the dashboard shows that honestly. Light 5 latches the finish
  time and stops that side's timer.
- **E2E check:** `POST` with a fresh id, then poll `GET` for up to 10 s. Items have a TTL
  attribute so the table doesn't fill up during rehearsals.
- **SPA:** one page, two columns (Terraform | Pulumi). Designed for a quarter of a 1080p
  beamer (~960×540) and still readable at 640×360:
  - Dark background, saturated colors. Sizes in `vmin`, so the page scales with the window.
  - Per column: tool name, big timer, 5 large lights with one-word labels (Table, Bus, λ,
    API, E2E).
  - State shown by shape *and* color: hollow grey ring = pending, solid green ✓ = done,
    red ✗ = failing (only after a light was green once, or for E2E).
  - Finished: the column header turns green, shows the final time, and 🏆 marks whichever
    side finished first.
  - Key `d` toggles a debug view (check details, error text, timestamps). Key `r` resets
    (with an on-page confirmation).
  - Reveal view (key `t`): wave timeline per side, first-green times as a small Gantt chart.

```
┌──────────────────────────┬──────────────────────────┐
│ TERRAFORM         04:12  │ PULUMI            03:58 🏆│
│                          │                          │
│  ●    ●    ●    ○    ○   │  ●    ●    ●    ●    ●   │
│  ✓    ✓    ✓             │  ✓    ✓    ✓    ✓    ✓   │
│ Table Bus  λ   API  E2E  │ Table Bus  λ   API  E2E  │
└──────────────────────────┴──────────────────────────┘
```

## Run book

| When | Step |
|---|---|
| Day before | `race-prep` for both arenas. One full dress rehearsal on the beamer laptop. `race-nuke` |
| T-30 min | Start the containers (still idle), start the observer (host SSO login), open the dashboard in a corner. Start the LocalStack fallback |
| T-15 min | Agent credentials per container ([`AGENT-CREDENTIALS.md`](AGENT-CREDENTIALS.md)). 1 h session, so no earlier |
| In the talk | `race-start` (both agents + timers) |
| Reveal | Dashboard timeline, `git diff` per arena, rehearsal stats |
| After the talk | `race-nuke`: `terraform destroy` / `pulumi destroy` per arena, then a sweep that deletes anything left with prefix `race-` or tag `race`, then `race-reset` |

## Rehearsal

About 10 runs per tool, with the same model and spec. Record per run: total time, time per
wave, number of applies, number of fix loops, whether the agent kept to the waves, and
tokens/cost. The result is a small table for the reveal ("Terraform won 6 of 10, median
5:10 vs. 5:40") and the basis for tuning the spec. **Do not tune the spec in favour of one
side.** Every spec change applies to both sides, and earlier runs are discarded after it.

## Risks

| Risk | Mitigation |
|---|---|
| Agent stuck in a fix loop (IAM propagation, missing invoke permission) | Kick off early. Hard timeout of 25 min. That would be a talking point in itself |
| Agents ignore the waves | Explicit spec wording, `verify` gate. If needed, a hook that blocks the next apply |
| Venue network / AWS hiccup | LocalStack run in parallel, recorded run |
| Expired credentials mid-race | 1 h session fetched at T-15 min. If it expires: re-login and restart the agent, state is kept |
| Agents interfere with each other | Name prefixes + tag ABAC in IAM, separate containers and state |
| Leftover cost | Everything is serverless and on-demand. `race-nuke` sweep |
| Unfair warm-up difference | `race-prep` + `verify 1` before the start on both sides |

## Decisions

| Question | Decision |
|---|---|
| AWS account / region | `166107811437`, `eu-central-1` (one account for setup, agents and observer) |
| Agent model | Opus 5.5, effort `medium`, same on both sides |
| Where it runs | Speaker's host, two agent-factory containers under Podman |
| API Gateway ABAC | Verify in `166107811437` during step 3 |
| Agent credentials | SSO device-code login per container, export the restricted `race-agent-*` role credentials into the shell, then log out and delete `~/.aws` before Claude starts. No IAM user, nothing in the worktree. 1 h session (role chaining). Guide: [`AGENT-CREDENTIALS.md`](AGENT-CREDENTIALS.md) |

## Open decisions

- [ ] Agenda: +5 min fits in 45 min only if a core showcase gets shorter or Q&A shrinks (TBD)
- [ ] Starting the agents: `af run` can't pass env vars, so credentials are set by hand in each container
      ([`AGENT-CREDENTIALS.md`](AGENT-CREDENTIALS.md)) and Claude is started by hand in both at the same moment.
      `race-start` then only starts the dashboard timers (key `s`). Confirm
- [ ] LocalStack edition (Pro needed for API Gateway v2?)

## Implementation steps

1. `app/` Lambda code + `checks/checks.mjs` + `verify` (test the checks against a hand-built reference stack)
2. Reference solutions (`arena/*/final`, not shown to the agents) as proof that the spec is solvable and that the checks work
3. `setup/` IAM roles + boundary. Test with the agent role that the reference solutions deploy and cross-prefix access fails
4. `observer/` server + SPA. Test at 960×540 and 640×360 on a real projector
5. Scripts: `race-prep`, `race-start`, `race-reset`, `race-nuke`
6. `SPEC.md` final wording, then the rehearsal series, then tune both sides equally
7. LocalStack variant of the arenas + checks (endpoint override)

## Status (2026-12-07)

- [x] `CONTRACT.md` (interfaces), `SPEC.md` (template)
- [x] Step 1: `app/` Lambdas, `checks/` + `verify`, `scripts/sync-src.sh`. `npm test`: 19/19 (mocked SDK)
- [x] Step 2: both reference solutions deploy on AWS with their agent roles and reach `verify 5`
  (Terraform 17 resources, Pulumi 18). Terraform permissions use `replace_triggered_by`, so a
  replaced Lambda keeps its invoke permission
- [x] Step 3: `setup/` applied, `race-iam-test` **97/97 green** (2026-12-07): deploy, refresh without
  drift, tag drift repair, replace, all fences between the sides, IAM escapes, boundary ceiling.
  ABAC `strict` works. Findings on the way:
  - Role chaining from `CrewSandboxArtunSubasi` is denied by the org. Access per race role:
    console Switch Role from the trampoline account `214937544719`, then `aws login --profile <role>`
    (roles carry `SignInLocalDevelopmentAccess`)
  - A4 false: `/tags/*` sees no resource tags → tag/untag unscoped, the `race` key is create-only
  - Tags in `CreateStage`/`CreateApi` are checked as `apigateway:TagResource` and as `POST` on a
    URL-encoded `/tags` placeholder
  - IAM changes need ~1–2 min before a test run; `verify` retries a fresh API's 404 for 10 s
- [~] Step 4: observer + SPA, checked on screen by the operator in `--simulate` mode. Not yet against real resources
- [x] Step 5: `race-prep`, `race-agent`, `race-start`, `race-nuke` (`--dry-run`), `race-reset`, `race-stats`.
  `race-prep tf|pulumi --skip-preflight` both build their run dir; tf inits from the offline mirror
- [x] Egress: the registries and `*.execute-api.eu-central-1.amazonaws.com` pass the proxy
- [ ] Not tested against LocalStack (not reachable at `$LOCALSTACK_HOST`). AWS: tested on the host, not yet from inside a container
- Known: `.cache/cli.tfrc` holds a macOS host path, so the 01–08 offline mirror doesn't work inside
  the container (`race-prep` writes its own tfrc). The mirror (`.cache/`, git-ignored) now also has
  aws 6.71.0 for linux_arm64/amd64

### Next

1. `AGENT-CREDENTIALS.md`: replace the SSO device-code flow with Switch Role + `aws login --remote`
   inside the containers (no browser there); test it in one container
2. Observer against the real stacks (`race-iam-test --keep`, then the observer with `race-observer`)
3. First rehearsal runs
