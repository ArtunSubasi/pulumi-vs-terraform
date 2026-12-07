# Agent credentials: SSO in a browserless container

> **Outdated.** This account has no IAM Identity Center and the organization denies role
> chaining. Current flow: Switch Role + `aws login --remote`, see
> [`SANDBOX.md`](SANDBOX.md#2-credentials-in-each-sandbox).

How each race container gets AWS credentials for **only** its restricted role
(`race-agent-tf` / `race-agent-pulumi`) without an IAM user, without long-lived keys and
without anything in the worktree. Run this by hand in each container's shell **before**
starting Claude Code, in the shell that will start Claude. Plan context:
[`PLAN.md`](PLAN.md#aws-access).

## Why it's done this way

- The container has no browser. The device-code flow prints a URL and a code. You approve
  in the browser on the host, and the CLI continues on its own. Nothing needs to be pasted
  back.
- An SSO login leaves a token (`~/.aws/sso/cache`) and cached role credentials
  (`~/.aws/cli/cache`) that grant **everything your SSO user can do**, in every assigned
  account and permission set. The agent runs without permission prompts, so it could find
  and use them. So the flow exports the restricted role's temporary credentials into the
  shell, then logs out and deletes `~/.aws` before Claude starts.
- `~/.aws` is tmpfs in the sandbox and dies with the container anyway. Credentials never go
  into `/workspace`, because that is the git worktree.

## Prerequisites (once, done by `98-ai-race/setup/`)

- Roles `race-agent-tf` and `race-agent-pulumi` exist in `166107811437`, and their trust
  policy allows your SSO role, e.g. principal `arn:aws:iam::166107811437:root` with the
  condition `aws:PrincipalArn` like
  `arn:aws:iam::166107811437:role/aws-reserved/sso.amazonaws.com/*/AWSReservedSSO_<PermissionSet>_*`.
- Your SSO permission set allows `sts:AssumeRole` on `arn:aws:iam::166107811437:role/race-agent-*`.
- You know your SSO start URL and the SSO region.

## Timing: the session lasts at most 1 hour

Assuming a role from SSO role credentials is *role chaining*. AWS caps those sessions at
**1 hour**, whatever the role's `MaxSessionDuration` is. So run this at most ~15 min
before the talk starts. That covers kick-off after 01 plus a race of about 30 min.

Need longer? An IAM Identity Center permission set that carries the race policy directly
(instead of the chained role) allows up to 12 h. That needs Identity Center admin rights.

## Steps (per container)

Use `race-agent-tf` in the Terraform container and `race-agent-pulumi` in the Pulumi container.

```bash
ROLE=race-agent-tf          # or race-agent-pulumi

# 1. SSO login via device code
aws configure sso --use-device-code
#    Prompts: session name (e.g. "race"), start URL, SSO region, scopes (default),
#    then open the printed URL on the host, enter/confirm the code, approve.
#    Back in the container: pick account 166107811437 and your permission set,
#    default region eu-central-1, output json, profile name "me".

# 2. Profile for the restricted role, chained from "me"
aws configure set role_arn "arn:aws:iam::166107811437:role/$ROLE" --profile race-agent
aws configure set source_profile me --profile race-agent
aws configure set region eu-central-1 --profile race-agent

# 3. Export only the restricted role's temporary credentials into this shell
eval "$(aws configure export-credentials --profile race-agent --format env)"
export AWS_REGION=eu-central-1 AWS_DEFAULT_REGION=eu-central-1

# 4. Drop all broad SSO access before the agent starts
aws sso logout --profile me    # revokes the SSO token server-side
rm -rf ~/.aws                  # config, SSO token cache, cached SSO role credentials

# 5. Verify (see below), then start Claude Code from this same shell
```

## Verify before starting Claude

```bash
aws sts get-caller-identity
#   "Arn": "arn:aws:sts::166107811437:assumed-role/race-agent-tf/..."   <- must be the race role

echo "$AWS_CREDENTIAL_EXPIRATION"   # about 1 h from now
ls -A ~/.aws 2>/dev/null            # must print nothing
env | grep -c '^AWS_SSO\|^AWS_PROFILE' # must be 0
./verify 1 || true                  # in the arena dir: runs (fails with "table missing" before the race, not with an auth error)
```

Optional negative check: `aws iam list-users` must fail with `AccessDenied`.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `aws configure sso` complains "Input is not a terminal" | It needs an interactive shell. Run it in the container's terminal, not piped |
| `AccessDenied` on `sts:AssumeRole` in step 3 | Trust policy doesn't match your `AWSReservedSSO_*` role ARN, or the permission set lacks `sts:AssumeRole` |
| `ExpiredToken` during the race | The 1 h session ran out. Stop the agent, repeat the steps, restart it with the same spec (the state is still there). Next time fetch later |
| `get-caller-identity` shows `AWSReservedSSO_*` | The export used profile `me` instead of `race-agent`. Unset the `AWS_*` vars, then repeat from step 2 (re-login needed if `~/.aws` is already gone) |

## After the talk

The race credentials may have expired. For cleanup (`race-nuke`), log in again the same
way, or run the cleanup on the host with your normal SSO profile. Exiting the container
removes everything else.
