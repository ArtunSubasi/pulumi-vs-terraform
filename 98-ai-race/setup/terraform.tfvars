# The operator's role (not an AWSReservedSSO_* permission set). Both patterns: with and
# without a role path, since ArnLike on aws:PrincipalArn sees the full path.
operator_principal_arns = [
  "arn:aws:iam::166107811437:role/CrewSandboxArtunSubasi",
  "arn:aws:iam::166107811437:role/*/CrewSandboxArtunSubasi",
]
