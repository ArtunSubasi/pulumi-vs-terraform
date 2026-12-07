# Wave 4: HTTP API -> api Lambda

resource "aws_apigatewayv2_api" "api" {
  name          = "${local.prefix}api"
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.api.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "post_race" {
  api_id    = aws_apigatewayv2_api.api.id
  route_key = "POST /race"
  target    = "integrations/${aws_apigatewayv2_integration.api.id}"
}

resource "aws_apigatewayv2_route" "get_race" {
  api_id    = aws_apigatewayv2_api.api.id
  route_key = "GET /race/{id}"
  target    = "integrations/${aws_apigatewayv2_integration.api.id}"
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.api.id
  name        = "$default"
  auto_deploy = true
}

resource "aws_lambda_permission" "apigateway" {
  statement_id  = "AllowApiGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.api.execution_arn}/*/*"

  # A replaced function keeps its name but loses its resource policy: recreate the permission.
  lifecycle {
    replace_triggered_by = [aws_lambda_function.api]
  }
}
