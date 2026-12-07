# Wave 3: IAM roles, both Lambdas, rule target -> writer

# --- IAM ---------------------------------------------------------------------

data "aws_iam_policy_document" "lambda_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

# Basic logging, scoped to this side's functions (instead of AWSLambdaBasicExecutionRole).
data "aws_iam_policy_document" "logs" {
  statement {
    actions   = ["logs:CreateLogGroup"]
    resources = ["arn:aws:logs:*:*:log-group:/aws/lambda/${local.prefix}*"]
  }
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["arn:aws:logs:*:*:log-group:/aws/lambda/${local.prefix}*:*"]
  }
}

data "aws_iam_policy_document" "api" {
  source_policy_documents = [data.aws_iam_policy_document.logs.json]

  statement {
    actions   = ["events:PutEvents"]
    resources = [aws_cloudwatch_event_bus.bus.arn]
  }
  statement {
    actions   = ["dynamodb:GetItem"]
    resources = [aws_dynamodb_table.items.arn]
  }
}

data "aws_iam_policy_document" "writer" {
  source_policy_documents = [data.aws_iam_policy_document.logs.json]

  statement {
    actions   = ["dynamodb:PutItem"]
    resources = [aws_dynamodb_table.items.arn]
  }
}

resource "aws_iam_role" "api" {
  name                 = "${local.prefix}api-role"
  assume_role_policy   = data.aws_iam_policy_document.lambda_trust.json
  permissions_boundary = local.boundary_arn
}

resource "aws_iam_role_policy" "api" {
  name   = "${local.prefix}api"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api.json
}

resource "aws_iam_role" "writer" {
  name                 = "${local.prefix}writer-role"
  assume_role_policy   = data.aws_iam_policy_document.lambda_trust.json
  permissions_boundary = local.boundary_arn
}

resource "aws_iam_role_policy" "writer" {
  name   = "${local.prefix}writer"
  role   = aws_iam_role.writer.id
  policy = data.aws_iam_policy_document.writer.json
}

# --- Lambdas -----------------------------------------------------------------

data "archive_file" "api" {
  type        = "zip"
  source_dir  = "${path.module}/src/api"
  output_path = "${path.module}/out/api.zip"
}

data "archive_file" "writer" {
  type        = "zip"
  source_dir  = "${path.module}/src/writer"
  output_path = "${path.module}/out/writer.zip"
}

resource "aws_lambda_function" "api" {
  function_name    = "${local.prefix}api"
  role             = aws_iam_role.api.arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.api.output_path
  source_code_hash = data.archive_file.api.output_base64sha256

  environment {
    variables = {
      BUS_NAME   = aws_cloudwatch_event_bus.bus.name
      TABLE_NAME = aws_dynamodb_table.items.name
    }
  }

  # The inline policy must exist before the first invocation.
  depends_on = [aws_iam_role_policy.api]
}

resource "aws_lambda_function" "writer" {
  function_name    = "${local.prefix}writer"
  role             = aws_iam_role.writer.arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.writer.output_path
  source_code_hash = data.archive_file.writer.output_base64sha256

  environment {
    variables = {
      TABLE_NAME = aws_dynamodb_table.items.name
    }
  }

  depends_on = [aws_iam_role_policy.writer]
}

# --- EventBridge -> writer ---------------------------------------------------

resource "aws_cloudwatch_event_target" "writer" {
  rule           = aws_cloudwatch_event_rule.rule.name
  event_bus_name = aws_cloudwatch_event_bus.bus.name
  arn            = aws_lambda_function.writer.arn
}

resource "aws_lambda_permission" "events" {
  statement_id  = "AllowEventBridgeInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.writer.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.rule.arn

  # A replaced function keeps its name but loses its resource policy: recreate the permission.
  lifecycle {
    replace_triggered_by = [aws_lambda_function.writer]
  }
}
