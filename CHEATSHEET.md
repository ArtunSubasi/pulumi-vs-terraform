# Cheat sheet — the talk on one page

**Before:** `git status` clean, `make reset && make prep && make check && make reset`. Then, in two
terminals (left Terraform, right Pulumi): `source scripts/env.sh` + `export PULUMI_CONFIG_PASSPHRASE=…`.
**All code is finished:** walk through it, don't type it. An optional edit went wrong → `git restore .`
**Watermark:** 30 min core. Backup blocks 09–13 only if there's time or interest.

| ⏱ | # | Terraform (left) | Pulumi (right) | Say |
|---|---|---|---|---|
| 0:00 | **01 Bootstrap** · 3′ | show `versions.tf` + `main.tf` → `terraform init` → `cat .terraform.lock.hcl` → `apply` | `cd $(mktemp -d)` → `pulumi new typescript --name bootstrap --generate-only --yes` → tour → *(optional: `stack init dev` → Cloud login prompt, Ctrl-C → `login --local` + `whoami -v` → `logout`)* → `cd 01-bootstrap/pulumi` → show `backend:` in Pulumi.yaml + `@pulumi/random` in package.json → `stack init dev` → `up` | 2 files vs. a Node project. One dependency system vs. two (npm SDK + plugin). The state backend is a day-one choice in Pulumi: unpinned, it goes wherever the machine was last logged in (`pulumi whoami -v`) |
| 0:03 | **02 Hello world** · 4′ | show `random_password` + output (*optional: delete `sensitive` → error → `git restore`*) → `apply` → `plan -var prefix=prod` → `destroy` | show `RandomPassword` + export → `up` → `[secret]` → `config set prefix prod` → `preview --diff` → `destroy` | Same workflow, different words. `-/+` vs. `+-`. Saved plans: TF built in, Pulumi experimental |
| 0:07 | **03 State + refresh** · 4′ | show `aws_s3_bucket` → `apply` → `cat terraform.tfstate` (password in clear!) → console: tag `env` → `prod` → `plan` ✔ drift → `plan -refresh=false` ✘ | show `aws.s3.Bucket` → `up` → `stack export` (ciphertext) → console tag edit → `preview` ✘ → `preview --refresh` ✔ → `refresh` → `options: refresh: always` | **TF refreshes by default, Pulumi doesn't.** `@pulumi/aws` *is* the TF AWS provider (bridge) |
| 0:11 | **04 Abstraction** · 7′ | tour module + `for_each` → show `count = var.public ? 1 : 0` + `dynamic "source"` → `apply` → `state list` → `unzip -l out/bundle.zip` | tour `Service` class + `if (args.public)` → edit `jsonStringify` → `pulumi.output(JSON.stringify(...))` → `up` → `cat out/api.json` 💥 → `git restore service.ts` → `up` | HCL special constructs vs. map/if/arrays. **`Output<T>` is the price.** Replacement order: Pulumi create-before-delete! |
| 0:18 | **05 Environments** · 4′ | `workspace new dev` → `apply -var-file=envs/dev.tfvars` → show `prod.tfvars` → `workspace new prod` → show precondition → wrong var-file → error | show config reads + loop → `stack init dev` → `up` → `stack init prod` → `config set instanceCount three` → schema error → `--type int … 3` → `up` | Workspaces ≠ environments (dir-per-env). Stacks are first-class. `stack rm` deletes the stack file → `--preserve-config` |
| 0:22 | **06 Secrets** · 4′ | `export TF_VAR_api_token=…` → show sensitive output → `apply` → `output -json` 😬 → `grep s3cr3t terraform.tfstate` → ephemeral not in state | `config set apiToken …` → `preview` → "must be encrypted" → `--secret` → show outputs → `up` → `[secret]` → `grep` state: 0 hits | `sensitive` = display flag. Pulumi encrypts at rest. TF's answer: ephemeral + write-only (never stored). OpenTofu: state encryption (`06-secrets/opentofu`) |
| 0:26 | **07 Cloud encryption** · 3′ | `aws kms describe-key --key-id alias/tf-vs-pulumi-demo` → `cd opentofu` → show `key_provider "aws_kms"` + `keys = …` → `tofu init` → `apply` → `head -c 300 terraform.tfstate` (ciphertext + encrypted data key) | `unset PULUMI_CONFIG_PASSPHRASE` → `stack init dev --secrets-provider "awskms://alias/tf-vs-pulumi-demo?region=$AWS_REGION"` → `cat Pulumi.dev.yaml` (`encryptedkey`, no salt) → `config set --secret apiToken …` → `up` | No passphrase to share: access = IAM on the key, every decrypt in CloudTrail. Tofu encrypts the **whole** state, Pulumi only the **secrets**, but only Pulumi encrypts *inputs* you can commit (Tofu: SOPS). Terraform: backend-side only (S3 SSE-KMS) |
| 0:29 | **08 Testing** · 5′ | `cat tests/service.tftest.hcl` (show `run "rejects_uppercase_name"`) → `terraform test` | `cat service.test.ts` (show `it("rejects uppercase names")`) → `npm test` | Both have mocks now. Built-in declarative vs. your own toolchain. Gotcha: TF runs share state |
| 0:34 | **Q&A / backup** | 09 remote backend · 10 drift deep-dive · 11 providers & licensing · 12 refactoring (`moved` vs. `aliases`) · 13 ESC / Automation API | | |

## Neutral one-liners (when asked "which one?")

- **Terraform:** one declarative language, plan-first workflow, refresh by default, huge
  ecosystem and hiring pool. Limits: HCL expressiveness, secrets in plain-text state.
- **Pulumi:** real languages (types, tests, IDE, packages), secrets encrypted by default,
  stacks as a first-class concept. Limits: `Output<T>` learning curve, more moving parts
  (runtime, npm, plugins), no refresh by default.
- **OpenTofu:** drop-in Terraform fork (MPL). Adds state encryption, provider `for_each`,
  `-exclude`, `enabled`, early evaluation. Diverging since 1.6.

## If something breaks

| Symptom | Fix |
|---|---|
| `terraform init` wants network | `source scripts/env.sh` (sets `TF_CLI_CONFIG_FILE` to the mirror) |
| `Inconsistent dependency lock file` | someone ran `tofu` in a Terraform dir → `git checkout -- .terraform.lock.hcl && terraform init` |
| Pulumi asks for a passphrase repeatedly | `export PULUMI_CONFIG_PASSPHRASE=…` |
| `stack 'dev' already exists` | `pulumi stack select dev` (or `make reset ONLY=NN`) |
| `pulumi new`: directory not empty | `cd "$(mktemp -d)"` first |
| An optional edit left the code broken | `git restore .` in the project dir |
