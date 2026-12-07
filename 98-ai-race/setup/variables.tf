variable "account_id" {
  description = "The race account. The provider refuses to run against any other account."
  type        = string
  default     = "166107811437"
}

variable "region" {
  description = "The only region the agent roles may act in."
  type        = string
  default     = "eu-central-1"
}

variable "operator_principal_arns" {
  description = <<-EOT
    ARN patterns (ArnLike on aws:PrincipalArn) of the principals allowed to assume the race
    roles. Default: any IAM Identity Center permission set in the account. Tighten it to your
    own permission set, e.g.
    arn:aws:iam::166107811437:role/aws-reserved/sso.amazonaws.com/*/AWSReservedSSO_AdministratorAccess_*
  EOT
  type        = list(string)
  default = [
    # Identity Center in a region other than us-east-1 puts the region into the role path.
    "arn:aws:iam::166107811437:role/aws-reserved/sso.amazonaws.com/*/AWSReservedSSO_*",
    # Older / us-east-1 instances have no region segment.
    "arn:aws:iam::166107811437:role/aws-reserved/sso.amazonaws.com/AWSReservedSSO_*",
  ]

  validation {
    condition     = length(var.operator_principal_arns) > 0
    error_message = "At least one operator principal ARN pattern is required."
  }
}

variable "operator_user_arns" {
  description = "IAM user ARNs (may be in another account) that may assume the race roles directly, with MFA."
  type        = list(string)
  default     = []
}

variable "mfa_serial" {
  description = "MFA device ARN of the source profile's IAM user. Set it when the race roles are reached directly from an IAM user (operator_user_arns): their trust requires MFA, and the CLI then asks for a code."
  type        = string
  default     = null
}

variable "source_profile" {
  description = "Name of the operator's SSO profile in ~/.aws/config; used in the generated profile snippets."
  type        = string
  default     = "me"
}

variable "apigateway_abac" {
  description = <<-EOT
    How API Gateway v2 access is scoped for the agent roles (see README, "API Gateway ABAC"):
      strict   - create only with tag race=<tag>; every /apis/* action only on resources tagged race=<tag>
      api-only - as strict for the API itself (/apis/{id}); child resources (/apis/{id}/...) are shared
      off      - no tag conditions; both agents share /apis/*
    Step down only if the step-3 tests show that API Gateway does not evaluate the tag keys.
  EOT
  type        = string
  default     = "strict"

  validation {
    condition     = contains(["strict", "api-only", "off"], var.apigateway_abac)
    error_message = "apigateway_abac must be one of: strict, api-only, off."
  }
}
