locals {
  # Every resource name starts with this prefix (e.g. "${local.prefix}items").
  prefix = "race-tf-"

  # Every IAM role must carry this permissions boundary.
  boundary_arn = "arn:aws:iam::166107811437:policy/race-tf-boundary"
}
