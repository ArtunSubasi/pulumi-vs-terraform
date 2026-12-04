output "api_endpoint" {
  description = "Base URL of the HTTP API (POST /race, GET /race/{id})"
  value       = aws_apigatewayv2_api.api.api_endpoint
}
