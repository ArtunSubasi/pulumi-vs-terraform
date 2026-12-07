output "boundary_arns" {
  description = "Permissions boundary per side for the roles the agents create (must match CONTRACT.md)."
  value       = { for k, p in aws_iam_policy.boundary : k => p.arn }
}

output "agent_tf_role_arn" {
  description = "Role for the Terraform agent (race-tf-*)."
  value       = module.agent_tf.role_arn
}

output "agent_pulumi_role_arn" {
  description = "Role for the Pulumi agent (race-pulumi-*)."
  value       = module.agent_pulumi.role_arn
}

output "observer_role_arn" {
  description = "Read-only role for the observer dashboard."
  value       = aws_iam_role.observer.arn
}

locals {
  mfa_line = var.mfa_serial == null ? "" : "\n    mfa_serial       = ${var.mfa_serial}"
}

# terraform output -raw aws_config >> ~/.aws/config
output "aws_config" {
  description = "Profiles for ~/.aws/config, chained from the operator's SSO profile."
  value       = <<-EOT

    [profile race-agent-tf]
    role_arn         = ${module.agent_tf.role_arn}
    source_profile   = ${var.source_profile}${local.mfa_line}
    region           = ${var.region}
    duration_seconds = 3600

    [profile race-agent-pulumi]
    role_arn         = ${module.agent_pulumi.role_arn}
    source_profile   = ${var.source_profile}${local.mfa_line}
    region           = ${var.region}
    duration_seconds = 3600

    [profile race-observer]
    role_arn         = ${aws_iam_role.observer.arn}
    source_profile   = ${var.source_profile}${local.mfa_line}
    region           = ${var.region}
    duration_seconds = 3600
  EOT
}
