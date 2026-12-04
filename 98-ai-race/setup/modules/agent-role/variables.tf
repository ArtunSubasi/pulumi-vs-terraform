variable "name" {
  description = "Role name, e.g. race-agent-tf."
  type        = string
}

variable "prefix" {
  description = "Name prefix of every resource this agent may manage, e.g. race-tf-."
  type        = string

  validation {
    # Must not overlap the race's own roles (race-agent-*, race-observer).
    condition     = can(regex("^race-[a-z0-9]+-$", var.prefix)) && !startswith(var.prefix, "race-agent") && !startswith(var.prefix, "race-observer")
    error_message = "prefix must look like race-<side>- and must not collide with race-agent-* / race-observer."
  }
}

variable "tag" {
  description = "Value of the race tag on this side's resources (tf / pulumi). Scopes API Gateway."
  type        = string
}

variable "account_id" {
  description = "AWS account id of the race."
  type        = string
}

variable "region" {
  description = "The only region the role may act in."
  type        = string
}

variable "boundary_arn" {
  description = "ARN of this side's boundary (<prefix>boundary); every role the agent creates must carry it."
  type        = string
}

variable "assume_role_policy" {
  description = "Trust policy JSON (operator's SSO role only)."
  type        = string
}

variable "max_session_duration" {
  description = "Maximum session duration in seconds."
  type        = number
  default     = 3600
}

variable "protected_role_arns" {
  description = "ARN patterns of the race's own roles; the agent may only read them."
  type        = list(string)
}

variable "apigateway_abac" {
  description = "strict | api-only | off (see the root module variable)."
  type        = string
  default     = "strict"

  validation {
    condition     = contains(["strict", "api-only", "off"], var.apigateway_abac)
    error_message = "apigateway_abac must be one of: strict, api-only, off."
  }
}
