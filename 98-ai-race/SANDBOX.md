# Racing in sandboxes: arena repos

How each agent gets its own sandbox that contains the task and nothing else. Plan context:
[`PLAN.md`](PLAN.md#sandboxes). IAM and access: [`setup/README.md`](setup/README.md).

## Why separate repos

The talk repo holds the reference solutions (`reference/`) in its tree and in its history. An
agent running in a sandbox of this repo could read them, and with permission prompts
bypassed nothing stops it. So each side races in its own repo, made by `race-export`: no
reference solution, no history, nothing of the other side.

## 1. Export (talk repo)

```bash
cd 98-ai-race
scripts/race-export tf          # -> tmp/ai-race-tf/
scripts/race-export pulumi      # -> tmp/ai-race-pulumi/
# after a change to SPEC.md, app/, checks/ or the arena scaffold: same commands with --force
```

Each repo has branch `main` with one commit, tagged `scaffold`. Contents (Terraform side):

```
SPEC.md                       rendered for this side (prefix, tag, boundary, environment)
versions.tf providers.tf locals.tf main.tf .terraform.lock.hcl
src/api/ src/writer/          pre-written Lambda code
verify                        ./verify <wave>
.race/                        checks/, package.json, side, bin/ (operator scripts)
.gitignore
```

The Pulumi side has `Pulumi.yaml`, `package.json`, `package-lock.json`, `index.ts`,
`tsconfig.json` and `.pulumi-state/` instead of the `.tf` files.

Move both directories to the host and start one sandbox in each (`af run` takes `main` as
the worktree base).

## 2. Credentials (in each sandbox)

> **Not verified yet.** `aws login --remote` needs the sign-in service on the egress
> allowlist: `^([a-z0-9-]+\.)?signin\.aws\.amazon\.com$`. The credentials refresh about
> every 15 minutes through it, so the entry has to stay for the whole race.

Role chaining from the sandbox role is denied by the organization, so the sandbox logs in
to the race role directly:

1. Host browser: sign in to the trampoline account `214937544719`, then Switch Role to
   account `166107811437`, role `race-agent-tf` (Pulumi sandbox: `race-agent-pulumi`).
2. Sandbox shell:
   ```bash
   aws login --remote --profile race-agent-tf     # open the URL on the host, paste the code back
   export AWS_PROFILE=race-agent-tf
   aws sts get-caller-identity                    # ...:assumed-role/race-agent-tf/...
   ```

The sandbox then holds credentials for the restricted race role only. `~/.aws` is tmpfs and
dies with the container.

## 3. Prep, race, reveal, clean up (in each sandbox)

```bash
.race/bin/race-prep tf      # reset to tag "scaffold", pre-warm, preflight
.race/bin/race-agent tf     # start Claude Code with SPEC.md (press Enter on both sides together)
.race/bin/race-stats tf     # what the agent wrote, for the reveal
.race/bin/race-nuke tf      # destroy what the agent built in AWS
```

Pulumi sandbox: `pulumi` instead of `tf`, and `PULUMI_CONFIG_PASSPHRASE` exported in the
shell before `race-prep` and `race-agent` (any value; never written to disk).

`race-prep` resets the repo with `git reset --hard scaffold` and `git clean -fdx` every
time, so each rehearsal starts from the same state. It refuses while the state still holds
resources: run `race-nuke` first (or pass `--force` to orphan them).

The observer runs on the host as before (`AWS_PROFILE=race-observer node observer/server.mjs`
in the talk repo, then `s` in the dashboard to start the timers).

## What the agent can see

The whole repo, including `.race/`. The SPEC tells it to use `./verify` and leave `verify`
and `.race/` alone. The operator scripts in `.race/bin/` mention in comments that a
reference solution exists elsewhere, but not where, and it is not reachable from the
sandbox. Both sides also load the sandbox's global `~/.claude/CLAUDE.md`, the same on both.
