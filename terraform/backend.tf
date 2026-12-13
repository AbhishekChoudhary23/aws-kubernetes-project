terraform {
  # Partial configuration: the state bucket name contains the AWS account ID,
  # so it lives in the gitignored backend.hcl instead of this public file.
  # Initialise with: terraform init -backend-config=backend.hcl
  backend "s3" {
    key     = "state-file/terraform-sandbox.tfstate"
    region  = "ap-south-1"
    encrypt = true
  }
}
