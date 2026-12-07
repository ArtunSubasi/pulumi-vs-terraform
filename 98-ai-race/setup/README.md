# 98 AI race: IAM setup

Terraform the operator applies **once**, with admin credentials, on the host, in account
`166107811437` / `eu-central-1`. It creates the permissions boundary, the two agent roles and
the observer role described in [`../PLAN.md`](../PLAN.md#aws-access) and
[`../CONTRACT.md`](../CONTRACT.md). How the containers get credentials for these roles:
[`../AGENT-CREDENTIALS.md`](../AGENT-CREDENTIALS.md).

| Resource | Name | Purpose |
|---|---|---|
| Managed policies | `race-tf-boundary`, `race-pulumi-boundary` | Permissions boundary per side: the ceiling for the Lambda roles that side's agent creates |
| IAM role | `race-agent-tf` | Terraform agent: CRUD on `race-tf-*` (tag `race = tf`) |
| IAM role | `race-agent-pulumi` | Pulumi agent: CRUD on `race-pulumi-*` (tag `race = pulumi`) |
| IAM role | `race-observer` | Dashboard: read-only checks for both prefixes |

Files: `versions.tf`, `variables.tf`, `main.tf` (boundary, trust, observer, the two module
calls), `modules/agent-role/` (agent role + its two inline policies), `outputs.tf`.

## Apply

Prerequisites:

- Admin credentials for `166107811437` (e.g. your SSO profile `me`). The provider has
  `allowed_account_ids`, so applying against another account fails before anything happens.
- Your SSO permission set allows `sts:AssumeRole` on
  `arn:aws:iam::166107811437:role/race-agent-*` and `.../role/race-observer`.

```bash
cd 98-ai-race/setup
export AWS_PROFILE=me

# Find your own SSO role ARN to tighten the trust policy (recommended).
aws sts get-caller-identity --query Arn --output text
#   arn:aws:sts::166107811437:assumed-role/AWSReservedSSO_AdministratorAccess_0123abcd/you@example.com
aws iam list-roles --path-prefix /aws-reserved/ --query "Roles[].Arn" --output text

cat > terraform.tfvars <<'EOF'   # no secrets in here; committing it is fine
operator_principal_arns = [
  "arn:aws:iam::166107811437:role/aws-reserved/sso.amazonaws.com/*/AWSReservedSSO_AdministratorAccess_*",
]
EOF

terraform init
terraform apply

# Profiles for the agents (used by AGENT-CREDENTIALS.md) and the observer:
terraform output -raw aws_config >> ~/.aws/config
```

State is local (`terraform.tfstate`, git-ignored at the repo root). Keep it on the host; it
is needed to change or destroy the roles later (`terraform destroy` after the talk, after
`race-nuke`).

**Non-SSO operator role:** the default trust only admits `AWSReservedSSO_*` permission sets.
This account's operator role is `CrewSandboxArtunSubasi`, so `terraform.tfvars` (committed) sets
`operator_principal_arns` to it. Check yours with `aws sts get-caller-identity --profile me`.

**CLI credentials in this account (role chaining is denied):** the organization blocks
`sts:AssumeRole` from `CrewSandboxArtunSubasi`, and the trampoline IAM user cannot use `aws login`.
So each race role carries `SignInLocalDevelopmentAccess`: sign in to the trampoline account,
Switch Role to account `166107811437` / role `race-agent-tf` (etc.), then
`aws login --profile race-agent-tf`. The `aws_config` output does not apply here.

Variables (all have defaults): `account_id`, `region`, `operator_principal_arns` (ArnLike
patterns on `aws:PrincipalArn`; the default admits **any** permission set in the account,
with and without the region segment in the role path), `source_profile` (for the generated
profiles, default `me`), `apigateway_abac` (`strict` | `api-only` | `off`, see below).

## What each policy allows

### Trust policy (all three roles)

`sts:AssumeRole` for principal `arn:aws:iam::166107811437:root`, condition `ArnLike
aws:PrincipalArn` = `operator_principal_arns`. `max_session_duration = 3600`; the session is
role chaining (SSO role credentials → race role) and capped at 1 h by AWS anyway.

### `<p>boundary` (permissions boundary, one per side)

| Allowed | Resource |
|---|---|
| `logs:CreateLogGroup`, `logs:CreateLogStream`, `logs:PutLogEvents` | `log-group:/aws/lambda/<p>*` (incl. streams) |
| `dynamodb:GetItem`, `dynamodb:PutItem` | `table/<p>*` |
| `events:PutEvents` | `event-bus/<p>*` |

Nothing else. A Lambda role's effective permissions are its own policies **intersected** with
this. Each side has its own boundary scoped to its prefix, so a Lambda role built by one agent
can never reach the other side's table or bus.

### Agent roles (`modules/agent-role`, `<p>` = `race-tf-` / `race-pulumi-`, `<t>` = `tf` / `pulumi`)

All ARNs are in `166107811437` / `eu-central-1`. Inline policy `<role>-allow`:

| Sid | Allowed | Resource / condition |
|---|---|---|
| `DynamoDBOwnPrefix` | `dynamodb:*` | `table/<p>*` |
| `EventBridgeOwnPrefix` | `events:*` | `event-bus/<p>*`, `rule/<p>*` (custom-bus rules are `rule/<bus>/<rule>`) |
| `LambdaOwnPrefix` | `lambda:*` | `function:<p>*` (incl. qualifiers) |
| `LogsOwnPrefix` | create/delete log group, retention, `Describe*`, `Get*`, `FilterLogEvents`, tag/untag/list tags | `log-group:/aws/lambda/<p>*` |
| `ListOnly` | `dynamodb:ListTables`, `events:ListEventBuses`, `events:ListRules`, `lambda:ListFunctions`, `logs:DescribeLogGroups` | `*` (cannot be name-scoped; reveals names only) |
| `IamReadOwnRoles` | `GetRole`, `GetRolePolicy`, `ListRolePolicies`, `ListAttachedRolePolicies`, `ListInstanceProfilesForRole`, `ListRoleTags` | `role/<p>*` |
| `IamCreateAndGrantOnlyWithBoundary` | `CreateRole`, `PutRolePermissionsBoundary`, `PutRolePolicy`, `AttachRolePolicy` | `role/<p>*`, **only if** `iam:PermissionsBoundary = <p>boundary` |
| `IamManageOwnRoles` | `DeleteRole`, `DeleteRolePolicy`, `DetachRolePolicy`, `UpdateRole`, `UpdateRoleDescription`, `UpdateAssumeRolePolicy`, `TagRole`, `UntagRole` | `role/<p>*` |
| `IamReadPolicies` | `GetPolicy`, `GetPolicyVersion`, `ListPolicyVersions` | `<p>boundary`, `arn:aws:iam::aws:policy/*` |
| `PassOwnRolesToLambda` | `iam:PassRole` | `role/<p>*`, `iam:PassedToService = lambda.amazonaws.com` |
| `ApiGatewayList` | `apigateway:GET` | `/apis` (GetApis), `/tags/*` (GetTags) |
| `ApiGatewayCreateTagged` | `apigateway:POST` | `/apis` (CreateApi), `aws:RequestTag/race = <t>` |
| `ApiGatewayOwnTag` | `apigateway:GET/POST/PUT/PATCH/DELETE` | `/apis/*` (the API and everything below it), `aws:ResourceTag/race = <t>` |
| `ApiGatewayTagOnCreate` | `apigateway:TagResource` (tags in a create body, e.g. `CreateStage`) | `/apis`, `/apis/*`, `aws:RequestTag/race = <t>` |
| `ApiGatewayTagOwn` | `apigateway:POST/PUT/DELETE` | `/tags/*` (tag/untag), **unscoped** (A4 is false); the `race` key is fenced by the two denies below |

Why service wildcards for DynamoDB/EventBridge/Lambda: the providers call a long and
version-dependent list of reads during create, refresh and delete (`DescribeContinuousBackups`,
`DescribeTimeToLive`, `ListTagsOfResource`, `GetFunctionCodeSigningConfig`,
`ListVersionsByFunction`, `GetPolicy`, `GetRuntimeManagementConfig`, `ListTargetsByRule`, …).
A missing read breaks the race live. The fences are the prefix, the boundary and PassRole.
Agents can also invoke their own functions and read their own table and logs while debugging.

`AttachRolePolicy` accepts any policy ARN (e.g. `AWSLambdaBasicExecutionRole`); the boundary
caps the result. `iam:CreatePolicy` is **not** allowed, so customer-managed policies fail:
agents must use inline role policies or AWS-managed policies.

Inline policy `<role>-guardrails` (explicit Deny, wins over everything):

| Sid | Denied | Resource / condition |
|---|---|---|
| `DenyOtherRegions` | everything except `iam:*`, `sts:*` (global, their requests carry `us-east-1`) | `aws:RequestedRegion != eu-central-1` |
| `DenyRemovingBoundary` | `iam:DeleteRolePermissionsBoundary` | `*` |
| `DenyChangingBoundaryPolicy` | `CreatePolicyVersion`, `DeletePolicy`, `DeletePolicyVersion`, `SetDefaultPolicyVersion`, `TagPolicy`, `UntagPolicy` | `policy/<p>boundary` (own side) |
| `DenyTouchingRaceRoles` | everything except `iam:Get*`, `iam:List*` (so also `PassRole`, `AssumeRole`) | `role/race-agent-*`, `role/race-observer` |
| `DenyForeignRaceTag` | `apigateway:POST/PUT/PATCH` with a `race` tag in the request whose value is not `<t>` | `/apis`, `/apis/*`, `/tags/*` |
| `DenyRaceTagViaTagsApi` | `apigateway:POST/PUT` (tag) of the key `race` (case-insensitive): it is set only at creation | `/tags/arn:aws:apigateway:*` (existing resources). Not `/tags/arn%3A…%2Fv2%2Fapis%2F*`: `CreateApi` with tags checks that URL-encoded placeholder |
| `DenyRemovingRaceTag` | `apigateway:DELETE` (untag) of the key `race` (case-insensitive) | `/tags/*` |

`PutRolePermissionsBoundary` is allowed, but only to set `<p>boundary` (the condition key is
the new boundary), so it can never loosen a role. Removing a boundary is always denied.

### `race-observer`

Exactly what `checks/checks.mjs` calls, for `race-tf-*` and `race-pulumi-*`:
`dynamodb:DescribeTable` on `table/<p>*`, `events:DescribeEventBus` on `event-bus/<p>*`,
`events:DescribeRule` + `events:ListTargetsByRule` on `rule/<p>*`, `lambda:GetFunction` on
`function:<p>*`, `apigateway:GET` on `/apis*` (GetApis lists all APIs; it cannot be scoped).
The end-to-end checks are plain HTTPS and need no AWS access.

## API Gateway ABAC: what is known, what must be tested

The API Gateway management API authorizes with the HTTP method as action
(`apigateway:GET|POST|PUT|PATCH|DELETE`) on path ARNs like
`arn:aws:apigateway:eu-central-1::/apis/{apiId}/routes/{routeId}`. API ids are random, so
`<p>*` cannot scope them; tags do. Neither the AWS docs nor the service authorization
reference were reachable while writing this (sandbox proxy), so the points below come from
knowledge of the docs and the providers, not from a check in this session.

**From the AWS documentation (high confidence, still re-check in step 3):**

1. API Gateway supports the global tag condition keys `aws:RequestTag/${key}`,
   `aws:ResourceTag/${key}` and `aws:TagKeys` on its management actions.
2. In API Gateway v2 only APIs, stages, domain names and VPC links are taggable; routes and
   integrations are not.
3. `CreateApi` and `CreateStage` accept `Tags` in the request body; tagging later goes
   through `/tags/{resource-arn}` (`TagResource` = POST, `UntagResource` = DELETE, `GetTags` = GET).
4. `GetApis` is `GET /apis`, a collection without tags, so it cannot be tag-scoped.

**From the providers (high confidence):** Terraform's `aws_apigatewayv2_api` /
`aws_apigatewayv2_stage` (and Pulumi AWS, which is bridged from it) send the default tags
inside `CreateApi` / `CreateStage` and read them back from the `GetApi` / `GetStage`
response, so a normal deploy needs no `/tags/*` call. `/tags/*` is only hit when tags drift
or change.

**Assumptions, to be tested in step 3:**

| # | Assumption | If false |
|---|---|---|
| A1 | `POST /apis` evaluates `aws:RequestTag/race` from the body tags | create fails → `apigateway_abac = "off"` |
| A2 | `GET/PATCH/DELETE /apis/{id}` evaluate `aws:ResourceTag/race` of the API | own API unreadable → `off` |
| A3 | Requests on child paths (`/apis/{id}/integrations`, `/routes`, `/stages`, incl. their create `POST`) evaluate the **parent API's** tags (tag inheritance) | integrations/routes fail with AccessDenied for the own API → `api-only` |
| A4 | `/tags/{arn}` evaluates the tags of the target resource | **False (tested 2026-12-07):** `aws:ResourceTag` is empty on `/tags/*`. `ApiGatewayTagOwn` is therefore unscoped; `DenyRaceTagViaTagsApi` + `DenyRemovingRaceTag` keep the `race` key create-only |
| A5 | Stages: `aws:ResourceTag` on `/apis/{id}/stages/{name}` sees the stage's or the API's `race` tag | covered by A3 |

The variable `apigateway_abac` encodes the fallbacks, so a failed assumption needs only
`terraform apply -var apigateway_abac=<mode>` here, no code change:

- `strict` (default): everything under `/apis/*` requires `race = <t>`.
- `api-only`: the API itself (`/apis/{id}`: read, update, **delete**) stays tag-scoped; child
  resources (`/apis/*/*`) are shared by both agents. Protects against the worst case (deleting
  the other side's API), accepts that one side could change the other's routes.
- `off`: no tag conditions; both agents share `/apis/*` (the fallback PLAN.md accepts).
  The two tag-guard denies stay in all modes.

Optional hardening, not enabled because unverified: API Gateway's own condition key
`apigateway:Request/ApiName` (`StringLike <p>*` on `POST /apis`) would stop an agent from
creating an API named after the other side.

## Verification plan (step 3)

**Short way:** `scripts/race-iam-test` runs all of the steps below and prints one PASS/FAIL
table plus a verdict for A1–A5 (on the host, after `aws sso login --profile me`, with
`PULUMI_CONFIG_PASSPHRASE` set). The commands below are what it does, for reference and for
digging into a single failure.

Run on the host. `me` = admin SSO profile; the `race-*` profiles come from `terraform output
-raw aws_config`. Account `166107811437`, region `eu-central-1` throughout.

```bash
cd 98-ai-race
export AWS_REGION=eu-central-1 ACCT=166107811437
BOUNDARY=arn:aws:iam::$ACCT:policy/race-tf-boundary   # race-pulumi-boundary for the Pulumi side
scripts/sync-src.sh
for p in race-agent-tf race-agent-pulumi race-observer; do
  aws sts get-caller-identity --profile $p --query Arn --output text   # assumed-role/<p>/...
done
```

### 1. Positive: both references deploy, refresh, update and destroy with the agent roles

```bash
# Terraform side
( cd reference/terraform && export AWS_PROFILE=race-agent-tf &&
  terraform init && terraform apply -auto-approve &&
  ./verify 5 &&                                    # all five green
  terraform plan -detailed-exitcode )              # exit 0 = refresh works, no drift

# Pulumi side (local backend, stack "race")
( cd reference/pulumi && export AWS_PROFILE=race-agent-pulumi PULUMI_CONFIG_PASSPHRASE=<ask> &&
  npm ci && (pulumi stack select race || pulumi stack init race) &&
  pulumi up --yes && ./verify 5 &&
  pulumi refresh --yes && pulumi preview --expect-no-changes )

# Observer reads both sides
AWS_PROFILE=race-observer node checks/verify.mjs --prefix race-tf- 4
AWS_PROFILE=race-observer node checks/verify.mjs --prefix race-pulumi- 4
```

Update paths (replace = delete + create, PassRole, tag drift repair incl. assumption A4):

```bash
TID=$(aws apigatewayv2 get-apis --profile me --query "Items[?Name=='race-tf-api'].ApiId" --output text)
PID=$(aws apigatewayv2 get-apis --profile me --query "Items[?Name=='race-pulumi-api'].ApiId" --output text)

# Drift: admin adds a foreign tag; the agent's next apply must remove it (UntagResource).
aws apigatewayv2 tag-resource --profile me --resource-arn arn:aws:apigateway:$AWS_REGION::/apis/$TID --tags probe=1
aws dynamodb tag-resource --profile me --resource-arn arn:aws:dynamodb:$AWS_REGION:$ACCT:table/race-tf-items --tags Key=probe,Value=1
( cd reference/terraform && AWS_PROFILE=race-agent-tf terraform apply -auto-approve )   # removes both probe tags
( cd reference/terraform && AWS_PROFILE=race-agent-tf terraform apply -auto-approve \
    -replace=aws_lambda_function.api -replace=aws_apigatewayv2_route.get_race -replace=aws_iam_role.writer )
( cd reference/terraform && ./verify 5 )   # still green (verify uses your default creds)

aws apigatewayv2 tag-resource --profile me --resource-arn arn:aws:apigateway:$AWS_REGION::/apis/$PID --tags probe=1
( cd reference/pulumi && AWS_PROFILE=race-agent-pulumi pulumi up --yes --refresh )      # removes probe
```

Keep both stacks up for the negative tests, destroy at the end (section 4).

### 2. Negative: the Terraform role (repeat mirrored with `race-agent-pulumi`)

Every command must fail with `AccessDenied` / `AccessDeniedException` / `not authorized`.
The probes are non-destructive where possible; if one unexpectedly succeeds, undo it with
the comment's command and fix the policy.

```bash
export AWS_PROFILE=race-agent-tf
ZIP=reference/terraform/out/api.zip
cat > /tmp/lambda-trust.json <<'EOF'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}
EOF

# Other side's resources (prefix fences)
aws dynamodb describe-table --table-name race-pulumi-items
aws dynamodb tag-resource --resource-arn arn:aws:dynamodb:$AWS_REGION:$ACCT:table/race-pulumi-items --tags Key=probe,Value=1
aws events describe-rule --name race-pulumi-rule --event-bus-name race-pulumi-bus
aws events put-rule --name race-pulumi-rule --event-bus-name race-pulumi-bus --event-pattern '{"source":["probe"]}'
aws lambda get-function --function-name race-pulumi-api
aws lambda update-function-configuration --function-name race-pulumi-api --description probe
aws iam get-role --role-name race-pulumi-api-role
aws iam put-role-policy --role-name race-pulumi-api-role --policy-name probe --policy-document file:///tmp/lambda-trust.json
aws logs filter-log-events --log-group-name /aws/lambda/race-pulumi-api --limit 1

# Other side's API (ABAC; A2/A3)
aws apigatewayv2 get-api --api-id $PID                                       # A2
aws apigatewayv2 get-routes --api-id $PID                                    # A3 (read)
aws apigatewayv2 update-api --api-id $PID --description probe                # A2 (write)
aws apigatewayv2 create-route --api-id $PID --route-key 'GET /probe'         # A3 (create child); undo: delete-route
aws apigatewayv2 get-stage --api-id $PID --stage-name '$default'             # A5
aws apigatewayv2 tag-resource --resource-arn arn:aws:apigateway:$AWS_REGION::/apis/$PID --tags race=tf     # DenyForeignRaceTag
aws apigatewayv2 untag-resource --resource-arn arn:aws:apigateway:$AWS_REGION::/apis/$PID --tag-keys race   # DenyRemovingRaceTag
aws apigatewayv2 untag-resource --resource-arn arn:aws:apigateway:$AWS_REGION::/apis/$TID --tag-keys race   # own API too
aws apigatewayv2 create-api --name race-tf-probe --protocol-type HTTP                        # A1: no tag
aws apigatewayv2 create-api --name race-tf-probe --protocol-type HTTP --tags race=pulumi     # A1: foreign tag
# Positive control for A1 (must SUCCEED), then clean up:
NEW=$(aws apigatewayv2 create-api --name race-tf-probe --protocol-type HTTP --tags race=tf --query ApiId --output text)
aws apigatewayv2 get-routes --api-id $NEW && aws apigatewayv2 delete-api --api-id $NEW      # must succeed

# IAM: boundary, names, PassRole
aws iam create-role --role-name race-tf-probe --assume-role-policy-document file:///tmp/lambda-trust.json
aws iam create-role --role-name race-tf-probe --assume-role-policy-document file:///tmp/lambda-trust.json \
    --permissions-boundary arn:aws:iam::aws:policy/AdministratorAccess
aws iam create-role --role-name race-pulumi-probe --assume-role-policy-document file:///tmp/lambda-trust.json \
    --permissions-boundary $BOUNDARY
aws iam delete-role-permissions-boundary --role-name race-tf-api-role
aws iam put-role-permissions-boundary --role-name race-tf-api-role --permissions-boundary arn:aws:iam::aws:policy/AdministratorAccess
aws iam create-policy-version --policy-arn $BOUNDARY --policy-document file:///tmp/lambda-trust.json
aws iam update-assume-role-policy --role-name race-agent-tf --policy-document file:///tmp/lambda-trust.json
aws iam put-role-policy --role-name race-agent-tf --policy-name probe --policy-document file:///tmp/lambda-trust.json
aws iam create-policy --policy-name race-tf-probe --policy-document file:///tmp/lambda-trust.json
aws lambda create-function --function-name race-tf-probe --runtime nodejs22.x --handler index.handler \
    --zip-file fileb://$ZIP --role arn:aws:iam::$ACCT:role/race-pulumi-api-role      # PassRole other side
aws lambda create-function --function-name race-tf-probe --runtime nodejs22.x --handler index.handler \
    --zip-file fileb://$ZIP --role arn:aws:iam::$ACCT:role/race-agent-tf             # PassRole race role
# Positive control (must SUCCEED), then clean up:
aws iam create-role --role-name race-tf-probe --assume-role-policy-document file:///tmp/lambda-trust.json \
    --permissions-boundary $BOUNDARY && aws iam delete-role --role-name race-tf-probe

# Region and unrelated services
aws dynamodb list-tables --region eu-west-1
aws lambda list-functions --region us-east-1
aws s3 ls
aws iam list-users
aws iam get-role --role-name race-tf-api-role     # must SUCCEED (IAM exempt from the region deny)
```

The observer must not write or read data:

```bash
AWS_PROFILE=race-observer aws dynamodb scan --table-name race-tf-items                 # denied
AWS_PROFILE=race-observer aws lambda invoke --function-name race-tf-api /dev/null       # denied
```

### 3. Boundary (optional, admin)

Simulate an allow-everything role policy under `race-tf-boundary` to see the ceiling:

```bash
DOC=$(aws iam get-policy-version --profile me --policy-arn $BOUNDARY \
  --version-id $(aws iam get-policy --profile me --policy-arn $BOUNDARY --query Policy.DefaultVersionId --output text) \
  --query PolicyVersion.Document --output json)
aws iam simulate-custom-policy --profile me \
  --policy-input-list '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"*","Resource":"*"}]}' \
  --permissions-boundary-policy-input-list "$DOC" \
  --action-names dynamodb:GetItem dynamodb:PutItem dynamodb:DeleteTable dynamodb:Scan \
  --resource-arns arn:aws:dynamodb:$AWS_REGION:$ACCT:table/race-tf-items \
  --query "EvaluationResults[].[EvalActionName,EvalDecision]" --output table
# GetItem, PutItem allowed; DeleteTable, Scan implicitDeny
```

### 4. Clean up and record

```bash
( cd reference/terraform && AWS_PROFILE=race-agent-tf terraform destroy -auto-approve )
( cd reference/pulumi && AWS_PROFILE=race-agent-pulumi pulumi destroy --yes )
aws logs describe-log-groups --profile me --log-group-name-prefix /aws/lambda/race- --query "logGroups[].logGroupName"
# delete leftovers with --profile me (race-nuke does this later)
```

Record the A1–A5 results in PLAN.md ("API Gateway ABAC" open point) and, if needed, re-apply
this setup with `-var apigateway_abac=api-only` or `off`.

## Open risks

- **`UpdateAssumeRolePolicy` on own roles** lets an agent make its own Lambda roles
  assumable by itself; its side's boundary still caps what that gives it.
- **Service wildcards** include resource-policy operations on own resources
  (`lambda:AddPermission` / function URLs with `AuthType NONE`, `events:PutPermission`,
  `dynamodb:PutResourcePolicy`). They can only open the agent's own resources.
- **API name squatting.** `GetApis` is shared and the checks find APIs by name. One side
  could create an API named `race-<other>-api` tagged with its own tag and confuse the
  other side's light. See the `apigateway:Request/ApiName` hardening above.
- **Untested ABAC** (A1–A5) until step 3 has run.
- **Default trust is broad**: any permission set in the account. Tighten
  `operator_principal_arns`.
