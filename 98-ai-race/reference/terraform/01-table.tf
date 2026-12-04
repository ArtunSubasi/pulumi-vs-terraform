# Wave 1: DynamoDB table

resource "aws_dynamodb_table" "items" {
  name         = "${local.prefix}items"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"

  attribute {
    name = "id"
    type = "S"
  }
}
