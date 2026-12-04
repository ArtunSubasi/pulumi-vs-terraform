terraform {
  required_version = ">= 1.11"

  # State stays local (terraform.tfstate next to this file). *.tfstate is git-ignored
  # at the repo root; keep it on the operator's machine.

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.71"
    }
  }
}
