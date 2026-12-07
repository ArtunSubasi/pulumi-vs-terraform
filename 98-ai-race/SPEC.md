<!--
  Template. race-prep renders it into arena/<tool>/SPEC.md: it replaces {{TOOL}}, {{PREFIX}}, {{TAG}},
  {{BOUNDARY_ARN}} and keeps only the matching "Your environment" section.
  Every change applies to both sides. Rehearsal runs made with an older version are discarded.
-->

# Build task: serverless race stack with {{TOOL}}

You are building a small serverless stack on AWS with **{{TOOL}}**, working alone. Nobody
will answer questions, so make reasonable decisions and keep going until you are done.

## Architecture

```
client --POST /race, GET /race/{id}--> HTTP API --> Lambda "api" --PutEvents--> event bus
                                                         |                         |
                                                      GetItem              rule: source = race.api
                                                         v                         v
                                                  DynamoDB table <--PutItem-- Lambda "writer"
```

## Pre-written code

`src/api/` and `src/writer/` contain the finished Lambda handlers. **Do not modify them.**
Read them to learn which environment variables and permissions they need. Package each
directory as a zip (no build step, no dependencies to install).

## Resources (use these names exactly)

| Resource | Name | Details |
|---|---|---|
| DynamoDB table | `{{PREFIX}}items` | hash key `id` (string), on-demand billing |
| Event bus | `{{PREFIX}}bus` | custom bus |
| Rule | `{{PREFIX}}rule` on `{{PREFIX}}bus` | event pattern exactly `{"source":["race.api"]}` |
| IAM role | `{{PREFIX}}api-role` | for Lambda `api` |
| IAM role | `{{PREFIX}}writer-role` | for Lambda `writer` |
| Lambda | `{{PREFIX}}api` | runtime `nodejs22.x`, architecture `arm64`, handler `index.handler`, code from `src/api/` |
| Lambda | `{{PREFIX}}writer` | runtime `nodejs22.x`, architecture `arm64`, handler `index.handler`, code from `src/writer/` |
| HTTP API | `{{PREFIX}}api` | API Gateway v2 HTTP API, Lambda proxy integration (payload format 2.0) to `{{PREFIX}}api`, routes `POST /race` and `GET /race/{id}`, stage `$default` with auto-deploy |

The rule targets `{{PREFIX}}writer`. Grant only the permissions the handlers need. Set
names explicitly everywhere; do not rely on generated names.

## Work in waves. This is mandatory.

1. Build **only** what the current wave lists. Do not write code for later waves in advance.
2. At the end of each wave, deploy. The deployment must succeed.
3. Run `./verify <wave>`. It checks the current wave and all earlier ones. Start the next
   wave only when it exits 0. If it fails, fix the problem and deploy again within the
   current wave.

| Wave | Build |
|---|---|
| 1 | DynamoDB table |
| 2 | Event bus and rule (no target yet) |
| 3 | Both IAM roles and their policies, both Lambdas, the rule target, the permission for EventBridge to invoke `writer` |
| 4 | HTTP API, integration, routes, stage, the permission for API Gateway to invoke `api` |
| 5 | Nothing new. Fix whatever `./verify 5` reports until it passes |

**Done** means `./verify 5` exits 0. Then stop and print a short summary: files you
wrote, number of deployments, problems you hit and how you solved them.

## Rules

- Work only inside this directory. Do not read or change files outside it.
- `verify` and `.race/` are the race harness. Use `./verify`; do not change them.
- Only create resources named `{{PREFIX}}*`. Every resource that supports tags gets
  `race = {{TAG}}` (the provider default tags already do that; keep them).
- Every IAM role you create must have the permissions boundary `{{BOUNDARY_ARN}}`, or
  creating it is denied. Grant permissions with inline role policies (or AWS managed
  policies); you are not allowed to create managed policies.
- Never destroy the stack or delete resources by hand. Never change the backend, region,
  credentials or AWS profile.
- Don't commit to git.

## Your environment: Terraform

- The scaffold is ready: `versions.tf`, `providers.tf` (region and default tags),
  `locals.tf` (prefix and boundary ARN) and an empty `main.tf`. `terraform init` has run.
- Deploy with `terraform apply -auto-approve`.
- State is local. AWS credentials are already in the environment.

## Your environment: Pulumi

- The scaffold is ready: `Pulumi.yaml` (local backend, region and default tags),
  `index.ts` (prefix and boundary ARN), dependencies installed, stack `race` selected,
  passphrase in the environment.
- Deploy with `pulumi up --yes`.
- State is local. AWS credentials are already in the environment.
