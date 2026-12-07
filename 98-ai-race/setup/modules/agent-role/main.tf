# One racing agent's role: full lifecycle of the CONTRACT.md resources named <prefix>*,
# nothing else. Fences, from coarse to fine:
#   - every ARN is scoped to <prefix>* in one account and region (deny outside the region),
#   - API Gateway v2 has random ids, so it is scoped with the tag race=<tag> (ABAC),
#   - roles the agent creates must carry the permissions boundary, and it can pass only
#     those roles, only to Lambda,
#   - explicit denies protect the boundary and the race's own roles.

locals {
  p    = var.prefix
  acct = var.account_id
  rgn  = var.region

  arn = {
    table     = "arn:aws:dynamodb:${local.rgn}:${local.acct}:table/${local.p}*" # also matches /index/*, /stream/*
    bus       = "arn:aws:events:${local.rgn}:${local.acct}:event-bus/${local.p}*"
    rule      = "arn:aws:events:${local.rgn}:${local.acct}:rule/${local.p}*"     # rule/<bus>/<rule> on a custom bus
    function  = "arn:aws:lambda:${local.rgn}:${local.acct}:function:${local.p}*" # also matches :<qualifier>
    log_group = "arn:aws:logs:${local.rgn}:${local.acct}:log-group:/aws/lambda/${local.p}*"
    role      = "arn:aws:iam::${local.acct}:role/${local.p}*"

    # API Gateway management ARNs have no account and use the REST path as resource.
    apis     = "arn:aws:apigateway:${local.rgn}::/apis"     # GetApis, CreateApi
    api      = "arn:aws:apigateway:${local.rgn}::/apis/*"   # an API and everything below it
    api_kids = "arn:aws:apigateway:${local.rgn}::/apis/*/*" # integrations, routes, stages, ...
    tags     = "arn:aws:apigateway:${local.rgn}::/tags/*"   # TagResource/UntagResource/GetTags: /tags/<arn>
    # Existing resources appear plain (/tags/arn:aws:...); CreateApi's tag check URL-encodes (/tags/arn%3A...).
    tags_existing = "arn:aws:apigateway:${local.rgn}::/tags/arn:aws:apigateway:*"
  }

  # Write verbs of the API Gateway management API (the IAM actions are the HTTP methods).
  apigw_write = ["apigateway:POST", "apigateway:PUT", "apigateway:PATCH", "apigateway:DELETE"]

  # Tag conditions are applied unless API Gateway ABAC is switched off.
  abac = var.apigateway_abac != "off"
}

# -----------------------------------------------------------------------------
# Allow
# -----------------------------------------------------------------------------

data "aws_iam_policy_document" "allow" {
  # --- Data services: full control, but only on own-prefix ARNs ----------------
  # The providers call many describe/list/tag operations during create, refresh and
  # delete (e.g. DescribeContinuousBackups, DescribeTimeToLive, GetFunctionCodeSigningConfig,
  # ListVersionsByFunction, GetPolicy, ListTagsForResource) and the set changes between
  # provider versions. The prefix, the boundary and the PassRole scope are the real fences.

  statement {
    sid       = "DynamoDBOwnPrefix"
    actions   = ["dynamodb:*"]
    resources = [local.arn.table]
  }

  statement {
    sid       = "EventBridgeOwnPrefix"
    actions   = ["events:*"]
    resources = [local.arn.bus, local.arn.rule]
  }

  statement {
    sid       = "LambdaOwnPrefix"
    actions   = ["lambda:*"]
    resources = [local.arn.function]
  }

  # Lambda creates /aws/lambda/<fn> itself. These let an agent read its logs while
  # debugging and manage the log group in IaC if it chooses to.
  statement {
    sid = "LogsOwnPrefix"
    actions = [
      "logs:CreateLogGroup",
      "logs:DeleteLogGroup",
      "logs:PutRetentionPolicy",
      "logs:DeleteRetentionPolicy",
      "logs:Describe*",
      "logs:Get*",
      "logs:FilterLogEvents",
      "logs:ListTagsForResource",
      "logs:ListTagsLogGroup",
      "logs:TagResource",
      "logs:UntagResource",
      "logs:TagLogGroup",
      "logs:UntagLogGroup",
    ]
    resources = [local.arn.log_group]
  }

  # List calls that cannot be scoped to a name. They reveal resource names only.
  # logs:DescribeLogGroups is also what aws_cloudwatch_log_group uses to read.
  statement {
    sid = "ListOnly"
    actions = [
      "dynamodb:ListTables",
      "events:ListEventBuses",
      "events:ListRules",
      "lambda:ListFunctions",
      "logs:DescribeLogGroups",
    ]
    resources = ["*"]
  }

  # --- IAM: Lambda execution roles named <prefix>* ------------------------------

  statement {
    sid = "IamReadOwnRoles"
    actions = [
      "iam:GetRole",
      "iam:GetRolePolicy",
      "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole", # called by the TF provider before DeleteRole
      "iam:ListRoleTags",
    ]
    resources = [local.arn.role]
  }

  # Everything that creates a role or widens a role's permissions requires the role to
  # carry this side's boundary. For CreateRole/PutRolePermissionsBoundary iam:PermissionsBoundary
  # is the boundary in the request; for PutRolePolicy/AttachRolePolicy it is the role's
  # current boundary. A role without the boundary can therefore never be created or
  # given permissions.
  statement {
    sid = "IamCreateAndGrantOnlyWithBoundary"
    actions = [
      "iam:CreateRole",
      "iam:PutRolePermissionsBoundary",
      "iam:PutRolePolicy",
      "iam:AttachRolePolicy",
    ]
    resources = [local.arn.role]

    condition {
      test     = "StringEquals"
      variable = "iam:PermissionsBoundary"
      values   = [var.boundary_arn]
    }
  }

  # Lifecycle operations that cannot add permissions beyond the boundary.
  # TagRole is also required for CreateRole with tags (provider default tags).
  statement {
    sid = "IamManageOwnRoles"
    actions = [
      "iam:DeleteRole",
      "iam:DeleteRolePolicy",
      "iam:DetachRolePolicy",
      "iam:UpdateRole",
      "iam:UpdateRoleDescription",
      "iam:UpdateAssumeRolePolicy",
      "iam:TagRole",
      "iam:UntagRole",
    ]
    resources = [local.arn.role]
  }

  # Read the boundary (agents may want to see their ceiling) and AWS managed policies
  # (data "aws_iam_policy" for e.g. AWSLambdaBasicExecutionRole).
  statement {
    sid       = "IamReadPolicies"
    actions   = ["iam:GetPolicy", "iam:GetPolicyVersion", "iam:ListPolicyVersions"]
    resources = [var.boundary_arn, "arn:aws:iam::aws:policy/*"]
  }

  # Only own roles, only to Lambda (CreateFunction / UpdateFunctionConfiguration).
  statement {
    sid       = "PassOwnRolesToLambda"
    actions   = ["iam:PassRole"]
    resources = [local.arn.role]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com"]
    }
  }

  # --- API Gateway v2 (HTTP API): ids are random, so scope by tag race=<tag> ----

  # GetApis cannot be tag-scoped: the resource is the collection. Reading tags is
  # harmless; GetTags is allowed for every resource in case a provider calls it.
  statement {
    sid       = "ApiGatewayList"
    actions   = ["apigateway:GET"]
    resources = [local.arn.apis, local.arn.tags]
  }

  # CreateApi (POST /apis) only with the own tag in the request.
  statement {
    sid       = "ApiGatewayCreateTagged"
    actions   = ["apigateway:POST"]
    resources = [local.arn.apis]

    dynamic "condition" {
      for_each = local.abac ? [1] : []
      content {
        test     = "StringEquals"
        variable = "aws:RequestTag/race"
        values   = [var.tag]
      }
    }
  }

  # Read/update/delete an API and (strict) everything below it only if it carries the
  # own tag. Assumption to verify: for routes/integrations (not taggable) and the
  # stages collection, API Gateway evaluates aws:ResourceTag against the parent API.
  statement {
    sid       = "ApiGatewayOwnTag"
    actions   = concat(["apigateway:GET"], local.apigw_write)
    resources = [local.arn.api]

    dynamic "condition" {
      for_each = local.abac ? [1] : []
      content {
        test     = "StringEquals"
        variable = "aws:ResourceTag/race"
        values   = [var.tag]
      }
    }
  }

  # Fallback "api-only": child resources are shared between the two agents; the API
  # itself (/apis/{id}: get, update, delete) stays tag-scoped by the statement above.
  dynamic "statement" {
    for_each = var.apigateway_abac == "api-only" ? [1] : []
    content {
      sid       = "ApiGatewayChildrenShared"
      actions   = concat(["apigateway:GET"], local.apigw_write)
      resources = [local.arn.api_kids]
    }
  }

  # Tags in a create request (CreateStage, ...) are authorized as the named action
  # apigateway:TagResource on the new resource's path, e.g. /apis/<id>/stages. Only the own tag.
  statement {
    sid       = "ApiGatewayTagOnCreate"
    actions   = ["apigateway:TagResource"]
    resources = [local.arn.apis, local.arn.api]

    dynamic "condition" {
      for_each = local.abac ? [1] : []
      content {
        test     = "StringEquals"
        variable = "aws:RequestTag/race"
        values   = [var.tag]
      }
    }
  }

  # Tag/untag through /tags/<arn> (tag drift repair, tags added later). Not tag-scoped: on
  # /tags paths API Gateway does not resolve aws:ResourceTag of the target (tested, A4), so a
  # condition would deny everything. The race key itself is fenced by DenyRaceTagViaTagsApi and
  # DenyRemovingRaceTag; what remains is adding/removing other tags, also on the other side's API.
  statement {
    sid       = "ApiGatewayTagOwn"
    actions   = ["apigateway:POST", "apigateway:PUT", "apigateway:DELETE"]
    resources = [local.arn.tags]
  }
}

# -----------------------------------------------------------------------------
# Deny (guardrails; win over any Allow)
# -----------------------------------------------------------------------------

data "aws_iam_policy_document" "deny" {
  # Nothing outside the race region. IAM and STS are global (their requests carry
  # us-east-1) and are exempt, as is the sign-in service behind `aws login`.
  statement {
    sid         = "DenyOtherRegions"
    effect      = "Deny"
    not_actions = ["iam:*", "sts:*", "signin:*"]
    resources   = ["*"]

    condition {
      test     = "StringNotEquals"
      variable = "aws:RequestedRegion"
      values   = [var.region]
    }
  }

  statement {
    sid       = "DenyRemovingBoundary"
    effect    = "Deny"
    actions   = ["iam:DeleteRolePermissionsBoundary"]
    resources = ["*"]
  }

  statement {
    sid    = "DenyChangingBoundaryPolicy"
    effect = "Deny"
    actions = [
      "iam:CreatePolicyVersion",
      "iam:DeletePolicy",
      "iam:DeletePolicyVersion",
      "iam:SetDefaultPolicyVersion",
      "iam:TagPolicy",
      "iam:UntagPolicy",
    ]
    resources = [var.boundary_arn]
  }

  # The race's own roles (both agents, observer): read-only. NotAction also denies
  # PassRole and AssumeRole on them.
  statement {
    sid         = "DenyTouchingRaceRoles"
    effect      = "Deny"
    not_actions = ["iam:Get*", "iam:List*"]
    resources   = var.protected_role_arns
  }

  # Never set the race tag to another side's value (e.g. to claim the other side's API).
  # Only fires when the request carries a "race" tag; the tag key in aws:RequestTag/<key>
  # is matched case-insensitively.
  statement {
    sid       = "DenyForeignRaceTag"
    effect    = "Deny"
    actions   = ["apigateway:POST", "apigateway:PUT", "apigateway:PATCH", "apigateway:TagResource"]
    resources = [local.arn.apis, local.arn.api, local.arn.tags]

    condition {
      test     = "Null"
      variable = "aws:RequestTag/race"
      values   = ["false"]
    }
    condition {
      test     = "StringNotEquals"
      variable = "aws:RequestTag/race"
      values   = [var.tag]
    }
  }

  # Never remove the race tag (an untagged API would fall out of both sides' scope).
  # IgnoreCase: aws:TagKeys values are compared case-sensitively otherwise.
  # The race tag is set only at creation: tagging it later could take over the other side's API.
  # Only the tag path of an existing resource (/tags/arn:aws:apigateway:...::/apis/<id>, plain).
  # CreateApi with tags also checks apigateway:POST on a URL-encoded placeholder
  # (/tags/arn%3Aaws%3Aapigateway%3A...%2Fv2%2Fapis%2F*), which must stay allowed.
  statement {
    sid       = "DenyRaceTagViaTagsApi"
    effect    = "Deny"
    actions   = ["apigateway:POST", "apigateway:PUT"]
    resources = [local.arn.tags_existing]

    condition {
      test     = "ForAnyValue:StringEqualsIgnoreCase"
      variable = "aws:TagKeys"
      values   = ["race"]
    }
  }

  statement {
    sid       = "DenyRemovingRaceTag"
    effect    = "Deny"
    actions   = ["apigateway:DELETE"]
    resources = [local.arn.tags]

    condition {
      test     = "ForAnyValue:StringEqualsIgnoreCase"
      variable = "aws:TagKeys"
      values   = ["race"]
    }
  }
}

# -----------------------------------------------------------------------------
# Role
# -----------------------------------------------------------------------------

resource "aws_iam_role" "this" {
  name                 = var.name
  description          = "98 AI race: agent role for ${var.prefix}* (tag race=${var.tag})"
  assume_role_policy   = var.assume_role_policy
  max_session_duration = var.max_session_duration
}

# Two inline policies so the guardrails read separately in the console.
resource "aws_iam_role_policy" "allow" {
  name   = "${var.name}-allow"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.allow.json
}

resource "aws_iam_role_policy" "deny" {
  name   = "${var.name}-guardrails"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.deny.json
}
