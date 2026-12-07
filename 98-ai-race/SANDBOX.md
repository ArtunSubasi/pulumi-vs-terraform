# Racing in sandboxes: arena repos

How each agent gets its own sandbox that contains the task and nothing else, and how to log
it in, prepare it, start it and clean up. Plan context: [`PLAN.md`](PLAN.md#sandboxes). IAM
and access: [`setup/README.md`](setup/README.md).

## Why separate repos

The talk repo holds the reference solutions (`reference/`) in its tree and in its history. An
agent running in a sandbox of this repo could read them, and with permission prompts
bypassed nothing stops it. So each side races in its own repo, made by `race-export`: no
reference solution, no history, nothing of the other side.

## Once: prerequisites

- `setup/` applied (race roles, boundaries, observer role), see [`setup/README.md`](setup/README.md).
- Egress allowlist of the sandbox proxy has the sign-in service, for `aws login` and for the
  credential refresh every ~15 min during the race:
  `^([a-z0-9-]+\.)?signin\.aws\.amazon\.com$`

## 1. Export the arena repos (talk repo)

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

## 2. Log in (in each sandbox, before race-prep)

Role chaining from the sandbox role is denied by the organization, so each sandbox logs in
to its race role directly. One side after the other, because the console is in one role at
a time:

1. **Host browser:** sign in to the trampoline account `214937544719`, then Switch Role:
   account `166107811437`, role `race-agent-tf`.
2. **Terraform sandbox:**
   ```bash
   aws login --remote --profile race-agent-tf --region eu-central-1
   #   open the printed URL in the host browser (still switched into race-agent-tf),
   #   confirm, paste the code back into the sandbox
   export AWS_PROFILE=race-agent-tf
   aws sts get-caller-identity --query Arn --output text
   #   arn:aws:sts::166107811437:assumed-role/race-agent-tf/...
   ```
3. **Host browser:** Switch Role to `race-agent-pulumi` (same account).
4. **Pulumi sandbox:** the same with `race-agent-pulumi`.

Only this one profile may be in the sandbox's `~/.aws`: no `aws login` for other roles, no
SSO, no keys. `race-prep` checks that. `~/.aws` is tmpfs and dies with the container.

Do this shortly before the race. Run `export AWS_PROFILE=...` in the shell that will run
`race-prep` and `race-agent`, so the agent inherits it.

## 3. Prepare (in each sandbox)

```bash
.race/bin/race-prep tf
```

Pulumi sandbox: first `read -rs PULUMI_CONFIG_PASSPHRASE; export PULUMI_CONFIG_PASSPHRASE`
(any value, never written to disk), then `.race/bin/race-prep pulumi`.

`race-prep`:

1. resets the repo with `git reset --hard scaffold` and `git clean -fdx`, so each rehearsal
   starts from the same state. It refuses while the state still holds resources: run
   `race-nuke` first (or pass `--force` to orphan them).
2. pre-warms: `npm ci` for the checks; Terraform `init`; Pulumi `npm ci`, stack `race`, aws plugin.
3. preflight: `~/.aws` holds only the `race-agent-<side>` login, `AWS_PROFILE` is
   `race-agent-<side>`, the caller is `assumed-role/race-agent-<side>/…`, and `./verify 1` fails
   with "missing" (nothing left over from an earlier run).

It ends with `READY` or `NOT READY` and the problems to fix.

## 4. Race

Host: start the observer (`AWS_PROFILE=race-observer node observer/server.mjs` in the talk
repo) and open the dashboard. Then type in both sandboxes and press Enter on both at the
same moment, and `s` in the dashboard:

```bash
.race/bin/race-agent tf          # Pulumi sandbox: .race/bin/race-agent pulumi
```

## 5. Reveal and clean up (in each sandbox)

```bash
.race/bin/race-stats tf          # what the agent wrote, compared to the scaffold
git diff                         # the code itself (git status for new files)
.race/bin/race-nuke tf           # destroy what the agent built in AWS
```

For the next rehearsal: login still valid → straight to step 3; otherwise step 2 again.

## Updating an arena repo after a change

`race-prep` resets to the tag `scaffold`, so copying new files into a sandbox does not stick:
the `scaffold` commit itself has to be replaced. No sandbox restart and no new login needed,
because the sandbox is a worktree of the host repo and shares its branches and tags.

```bash
# talk repo
scripts/race-export tf --force                    # fresh export in tmp/ai-race-tf/

# host, in the arena repo you moved
git fetch <talk repo worktree>/tmp/ai-race-tf main
git reset --hard FETCH_HEAD                       # main = new export
git tag -f scaffold FETCH_HEAD

# sandbox (by hand first, so the running race-prep does not overwrite itself)
git reset --hard scaffold
.race/bin/race-prep tf
```

Same for the Pulumi side with `ai-race-pulumi` / `pulumi`.

## What the agent can see

The whole repo, including `.race/`. The SPEC tells it to use `./verify` and leave `verify`
and `.race/` alone. The operator scripts in `.race/bin/` mention in comments that a
reference solution exists elsewhere, but not where, and it is not reachable from the
sandbox. Its AWS access is the race role's, and the `aws login` session lets it refresh
nothing else. Both sides also load the sandbox's global `~/.claude/CLAUDE.md`, the same on
both.

## Not verified yet

- That Terraform and Pulumi (AWS provider) read the `aws login` profile. The AWS CLI and the
  JS SDK (checks) do. The first rehearsal shows it: wave 1 must deploy.
- That the Terraform sandbox's login keeps working after the console switches to the
  Pulumi role (step 2.3).
