# The operator's role (not an AWSReservedSSO_* permission set). Both patterns: with and
# without a role path, since ArnLike on aws:PrincipalArn sees the full path.
operator_principal_arns = [
  "arn:aws:iam::166107811437:role/CrewSandboxArtunSubasi",
  "arn:aws:iam::166107811437:role/*/CrewSandboxArtunSubasi",
]

# The operator's IAM user in the identity account (MFA required), for direct access
# without role chaining. Console: Switch Role, account 166107811437, role race-agent-tf.
operator_user_arns = [
  "arn:aws:iam::214937544719:user/artun.subasi@gofore.com",
]

# CLI access to the race roles: console Switch Role from the trampoline user, then
# `aws login --profile <role>`. Do NOT append `terraform output aws_config` (role chaining from
# CrewSandboxArtunSubasi is denied by the org, and the trampoline user cannot `aws login`).
