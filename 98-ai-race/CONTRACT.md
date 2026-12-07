# AI race: interface contract

The fixed interfaces between the parts of the race (Lambda code, checks, arenas, reference
solutions, observer). All parts are built against this file. Change it first, then the
code. Background: [`PLAN.md`](PLAN.md).

## Layout

```
98-ai-race/
  package.json              one npm project for checks/ + observer/ + app tests (AWS SDK v3 clients)
  app/api/index.mjs         pre-written Lambda "api"
  app/writer/index.mjs      pre-written Lambda "writer"
  checks/checks.mjs         the five checks (library)
  checks/verify.mjs         CLI: node checks/verify.mjs --prefix race-tf- <wave>
  arena/terraform/          scaffold the Terraform agent starts from (incl. ./verify wrapper)
  arena/pulumi/             scaffold the Pulumi agent starts from (incl. ./verify wrapper)
  reference/terraform/      reference solution = arena scaffold + finished code (never shown to agents;
  reference/pulumi/           race-prep strips reference/ from the race worktree)
  observer/                 server.mjs + public/ (SPA)
  scripts/sync-src.sh       copies app/{api,writer} into arena/*/src and reference/*/src (git-ignored)
```

## Constants

| | Terraform side | Pulumi side |
|---|---|---|
| Prefix `<p>` | `race-tf-` | `race-pulumi-` |
| Tag | `race = tf` | `race = pulumi` |
| Account / region | `166107811437` / `eu-central-1` | same |
| Permissions boundary | `arn:aws:iam::166107811437:policy/race-tf-boundary` | `arn:aws:iam::166107811437:policy/race-pulumi-boundary` |
| State | local, `terraform.tfstate` | local file backend, stack `race` |

## Resources (names are exact)

| Resource | Name | Details |
|---|---|---|
| DynamoDB table | `<p>items` | hash key `id` (S), `PAY_PER_REQUEST` |
| Event bus | `<p>bus` | custom bus |
| Rule | `<p>rule` on `<p>bus` | event pattern exactly `{"source":["race.api"]}` |
| IAM role | `<p>api-role` | Lambda trust, boundary set. Allows `events:PutEvents` on the bus, `dynamodb:GetItem` on the table, basic logging |
| IAM role | `<p>writer-role` | Lambda trust, boundary set. Allows `dynamodb:PutItem` on the table, basic logging |
| Lambda | `<p>api` | `nodejs22.x`, `arm64`, handler `index.handler`, code = zip of `src/api/`, env `BUS_NAME=<p>bus`, `TABLE_NAME=<p>items` |
| Lambda | `<p>writer` | `nodejs22.x`, `arm64`, handler `index.handler`, code = zip of `src/writer/`, env `TABLE_NAME=<p>items` |
| Rule target | on `<p>rule` → `<p>writer` | + `lambda:InvokeFunction` permission for `events.amazonaws.com`, source ARN = rule |
| HTTP API | `<p>api` | API Gateway v2, protocol HTTP, Lambda proxy integration to `<p>api` with payload format `2.0`, routes `POST /race` and `GET /race/{id}`, stage `$default` with auto-deploy, + `lambda:InvokeFunction` permission for `apigateway.amazonaws.com` |

All taggable resources carry the tag. Explicit names everywhere (no Pulumi auto-naming).
Lambda creates the log groups `/aws/lambda/<p>*` itself; they are not managed by IaC, so `race-nuke` deletes them.

## Lambda behaviour

`api` (HTTP API payload v2, `event.routeKey`):

- `POST /race` → `id = crypto.randomUUID()` → `PutEvents` one entry `{ EventBusName: BUS_NAME,
  Source: "race.api", DetailType: "RaceEvent", Detail: JSON.stringify({ id }) }`.
  `FailedEntryCount > 0` → `502`. Success → `202 {"id": "<id>"}`.
- `GET /race/{id}` → `GetItem` on `TABLE_NAME`, key `id` → `200` with the item as plain JSON
  (`{"id","receivedAt"}`) or `404 {"message":"not found"}`.
- Anything else → `404`. Errors → `500 {"message": "<error name>"}` and logged.

`writer` (EventBridge event): `PutItem` `{ id: event.detail.id, receivedAt: <ISO time>,
expiresAt: <epoch seconds + 3600> }`.

Both are plain ESM, no dependencies beyond the AWS SDK v3 shipped in the Lambda runtime.

## Waves = lights

| Wave | Key | Label | Green when |
|---|---|---|---|
| 1 | `table` | Table | `DescribeTable <p>items` → `TableStatus = ACTIVE` |
| 2 | `bus` | Bus | `DescribeEventBus <p>bus` ok and `DescribeRule <p>rule` (on that bus) has the expected pattern (compare parsed JSON) |
| 3 | `lambda` | λ | `GetFunction` for both `<p>api` and `<p>writer` → `State = Active`, and `ListTargetsByRule` on `<p>rule` contains the ARN of `<p>writer` |
| 4 | `api` | API | an API named `<p>api` exists (`GetApis`, paginate) and `POST {ApiEndpoint}/race` returns 2xx |
| 5 | `e2e` | E2E | `POST {ApiEndpoint}/race` → id, then `GET {ApiEndpoint}/race/{id}` returns 200 with that id within 10 s (poll every 1 s) |

## `checks/checks.mjs` API

```js
export const WAVES = [
  { wave: 1, key: "table",  label: "Table" },
  { wave: 2, key: "bus",    label: "Bus" },
  { wave: 3, key: "lambda", label: "λ" },
  { wave: 4, key: "api",    label: "API" },
  { wave: 5, key: "e2e",    label: "E2E" },
];

// One check. Never throws: AWS/HTTP errors become { ok: false, detail }.
// error: true when the check could not look (credentials, network), not "resource missing".
// opts: { prefix: "race-tf-", region?: "eu-central-1", timeoutMs?: number }
export async function runCheck(wave, opts)   // -> { wave, key, ok: boolean, detail: string, error?: true }

// All five, in parallel. Same result shape, ordered by wave.
export async function runAll(opts)           // -> Array<{ wave, key, ok, detail }>
```

- Credentials and endpoint come from the SDK default chain (`AWS_PROFILE`, env vars,
  `AWS_ENDPOINT_URL` for LocalStack). No endpoint config in code.
- `detail` is one short human-readable line ("table race-tf-items ACTIVE",
  "rule race-tf-rule missing", …).

## `verify` (what the agents run)

- `node checks/verify.mjs --prefix <p> <wave>` runs waves `1..<wave>` **cumulatively** and
  prints one line per wave: `✓ 1 Table  table race-tf-items ACTIVE` / `✗ 3 λ  function race-tf-writer missing`.
  Exit 0 only if all of them are green.
- `arena/<tool>/verify` is an executable shell wrapper that calls it with the right prefix,
  so the agent only types `./verify 3`.

## Observer HTTP API

| Method + path | Response |
|---|---|
| `GET /` | the SPA |
| `GET /status` | `{ startedAt: ms \| null, now: ms, sides: { tf: Side, pulumi: Side } }` |
| `POST /start` | sets `startedAt = now` (only if not started), clears the latches → `204` |
| `POST /reset` | `startedAt = null`, clears all state → `204` |

`/status` also carries `mode: "real" | "simulate"`, and each side a `checkedAt: ms | null` (last finished check).

`Side = { label: "Terraform" | "Pulumi", prefix, finishedAt: ms | null,
alert: { kind: "auth" | "error", detail } | null,
lights: [{ wave, key, label, ok, error: boolean, detail, firstGreenAt: ms | null, everGreen: boolean }] }`

`error` = the last check could not look at AWS (shown as an amber "?" light, not as pending).
`alert` = the side has such a light; `auth` when the error looks like expired or missing credentials.

Checks run only after `/start`. `finishedAt` latches the first time `e2e` is green.
Port `8787` by default.
