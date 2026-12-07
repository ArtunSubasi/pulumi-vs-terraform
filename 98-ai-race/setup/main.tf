# IAM for the 98 AI race. Applied once by the operator with admin credentials.
# Creates: the permissions boundary, one agent role per side, the observer role.

provider "aws" {
  region = var.region

  # Guard against applying with the wrong SSO profile.
  allowed_account_ids = [var.account_id]

  default_tags {
    tags = {
      project    = "98-ai-race"
      managed-by = "98-ai-race/setup"
    }
  }
}

locals {
  # The two racing sides. Prefix and tag are fixed by CONTRACT.md.
  sides = {
    tf     = { prefix = "race-tf-", tag = "tf" }
    pulumi = { prefix = "race-pulumi-", tag = "pulumi" }
  }

  # Roles of the race infrastructure itself. The agents must never touch them.
  protected_role_arns = [
    "arn:aws:iam::${var.account_id}:role/race-agent-*",
    "arn:aws:iam::${var.account_id}:role/race-observer",
  ]

  # One-hour sessions: assuming a role from SSO credentials is role chaining,
  # which AWS caps at 1 h regardless of this value.
  max_session_duration = 3600
}

# -----------------------------------------------------------------------------
# Trust policy, shared by all three roles: only the operator's SSO role may assume them.
# -----------------------------------------------------------------------------

data "aws_iam_policy_document" "trust" {
  statement {
    sid     = "OperatorOnly"
    actions = ["sts:AssumeRole"]

    # "root" = this account; the condition then narrows it to the operator's role.
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${var.account_id}:root"]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:PrincipalArn"
      values   = var.operator_principal_arns
    }
  }

  # IAM users in another account (e.g. the org's identity account), MFA required. Lets the
  # operator reach the race roles directly, without role chaining.
  dynamic "statement" {
    for_each = length(var.operator_user_arns) > 0 ? [1] : []
    content {
      sid     = "OperatorUsersWithMfa"
      actions = ["sts:AssumeRole"]

      principals {
        type        = "AWS"
        identifiers = var.operator_user_arns
      }

      condition {
        test     = "Bool"
        variable = "aws:MultiFactorAuthPresent"
        values   = ["true"]
      }
    }
  }
}

# -----------------------------------------------------------------------------
# Permissions boundary: the ceiling for the Lambda execution roles the agents create.
# One per side (<prefix>boundary), scoped to that side's prefix, so a Lambda role built by
# one agent can never reach the other side's table or bus.
# -----------------------------------------------------------------------------

data "aws_iam_policy_document" "boundary" {
  for_each = local.sides

  statement {
    sid     = "LambdaLogs"
    actions = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
    # Trailing * also matches the ":log-stream:..." suffix of the stream ARNs.
    resources = ["arn:aws:logs:${var.region}:${var.account_id}:log-group:/aws/lambda/${each.value.prefix}*"]
  }

  statement {
    sid       = "TableItems"
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem"]
    resources = ["arn:aws:dynamodb:${var.region}:${var.account_id}:table/${each.value.prefix}*"]
  }

  statement {
    sid       = "PutEvents"
    actions   = ["events:PutEvents"]
    resources = ["arn:aws:events:${var.region}:${var.account_id}:event-bus/${each.value.prefix}*"]
  }
}

resource "aws_iam_policy" "boundary" {
  for_each = local.sides

  name        = "${each.value.prefix}boundary"
  description = "98 AI race: permissions boundary for the Lambda roles the agents create"
  policy      = data.aws_iam_policy_document.boundary[each.key].json
}

# -----------------------------------------------------------------------------
# Agent roles: one per side, same module.
# -----------------------------------------------------------------------------

module "agent_tf" {
  source = "./modules/agent-role"

  name                 = "race-agent-tf"
  prefix               = local.sides.tf.prefix
  tag                  = local.sides.tf.tag
  account_id           = var.account_id
  region               = var.region
  boundary_arn         = aws_iam_policy.boundary["tf"].arn
  assume_role_policy   = data.aws_iam_policy_document.trust.json
  max_session_duration = local.max_session_duration
  protected_role_arns  = local.protected_role_arns
  apigateway_abac      = var.apigateway_abac
}

module "agent_pulumi" {
  source = "./modules/agent-role"

  name                 = "race-agent-pulumi"
  prefix               = local.sides.pulumi.prefix
  tag                  = local.sides.pulumi.tag
  account_id           = var.account_id
  region               = var.region
  boundary_arn         = aws_iam_policy.boundary["pulumi"].arn
  assume_role_policy   = data.aws_iam_policy_document.trust.json
  max_session_duration = local.max_session_duration
  protected_role_arns  = local.protected_role_arns
  apigateway_abac      = var.apigateway_abac
}

# -----------------------------------------------------------------------------
# Observer: read-only, exactly what checks/checks.mjs calls, for both prefixes.
# -----------------------------------------------------------------------------

data "aws_iam_policy_document" "observer" {
  statement {
    sid       = "Table"
    actions   = ["dynamodb:DescribeTable"]
    resources = [for s in local.sides : "arn:aws:dynamodb:${var.region}:${var.account_id}:table/${s.prefix}*"]
  }

  statement {
    sid       = "Bus"
    actions   = ["events:DescribeEventBus"]
    resources = [for s in local.sides : "arn:aws:events:${var.region}:${var.account_id}:event-bus/${s.prefix}*"]
  }

  statement {
    sid     = "Rule"
    actions = ["events:DescribeRule", "events:ListTargetsByRule"]
    # Rules on a custom bus: rule/<bus>/<rule>.
    resources = [for s in local.sides : "arn:aws:events:${var.region}:${var.account_id}:rule/${s.prefix}*"]
  }

  statement {
    sid       = "Function"
    actions   = ["lambda:GetFunction"]
    resources = [for s in local.sides : "arn:aws:lambda:${var.region}:${var.account_id}:function:${s.prefix}*"]
  }

  statement {
    sid     = "ListApis"
    actions = ["apigateway:GET"]
    # GetApis = GET /apis. API ids are random, so no name scoping is possible;
    # "/apis*" also covers GET /apis/{id} should the checks ever need it.
    resources = ["arn:aws:apigateway:${var.region}::/apis*"]
  }
}

resource "aws_iam_role" "observer" {
  name                 = "race-observer"
  description          = "98 AI race: read-only checks for the dashboard (both sides)"
  assume_role_policy   = data.aws_iam_policy_document.trust.json
  max_session_duration = local.max_session_duration
}

resource "aws_iam_role_policy" "observer" {
  name   = "race-observer-read"
  role   = aws_iam_role.observer.id
  policy = data.aws_iam_policy_document.observer.json
}

# -----------------------------------------------------------------------------
# `aws login` for the race roles: switch into the role in the console, then
# `aws login --profile <role>` (in the containers: `aws login --remote`). Needed because
# role chaining from the sandbox role is denied by the organization, and the trampoline
# IAM user may not use `aws login` itself.
# -----------------------------------------------------------------------------

resource "aws_iam_role_policy_attachment" "signin" {
  for_each = {
    agent_tf     = module.agent_tf.role_name
    agent_pulumi = module.agent_pulumi.role_name
    observer     = aws_iam_role.observer.name
  }

  role       = each.value
  policy_arn = "arn:aws:iam::aws:policy/SignInLocalDevelopmentAccess"
}
