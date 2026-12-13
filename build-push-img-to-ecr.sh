#!/bin/bash
# ==============================================================================
# Build & push application images to Amazon ECR (build-push-img-to-ecr.sh)
# ==============================================================================
# Each image gets an immutable tag (git short SHA) plus the moving 'latest' tag.
# Deploy the SHA tag: it identifies exactly which commit is running and makes
# rollback a one-line manifest change.
#
# Usage:
#   ./build-push-img-to-ecr.sh            # tag = git short SHA
#   ./build-push-img-to-ecr.sh v1.2.3     # explicit tag
#   AWS_REGION=us-east-1 ./build-push-img-to-ecr.sh
# ==============================================================================

set -euo pipefail

export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL="*"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AWS_REGION="${AWS_REGION:-ap-south-1}"
TERRAFORM_DIR="${TERRAFORM_DIR:-$SCRIPT_DIR/terraform}"
IMAGE_TAG="${1:-$(git -C "$SCRIPT_DIR" rev-parse --short HEAD)}"

for tool in aws docker terraform git; do
  command -v "$tool" >/dev/null 2>&1 || { echo "ERROR: required tool '$tool' not found in PATH" >&2; exit 1; }
done

if [[ -z "${1:-}" && -n "$(git -C "$SCRIPT_DIR" status --porcelain -- application)" ]]; then
  echo "WARNING: application/ has uncommitted changes; tag '$IMAGE_TAG' will not match the commit contents." >&2
fi

BACKEND_ECR_URI=$(terraform -chdir="$TERRAFORM_DIR" output -raw ecr_backend_repository_uri | tr -d '\r')
FRONTEND_ECR_URI=$(terraform -chdir="$TERRAFORM_DIR" output -raw ecr_frontend_repository_uri | tr -d '\r')
ECR_REGISTRY="${BACKEND_ECR_URI%/*}"

echo "=== Building & pushing images ==="
echo "Registry: $ECR_REGISTRY"
echo "Tag:      $IMAGE_TAG"

aws ecr get-login-password --region "$AWS_REGION" \
  | docker login --username AWS --password-stdin "$ECR_REGISTRY"

build_and_push() {
  local name="$1" uri="$2" context="$3"

  echo ""
  echo "--- $name ---"
  docker build -t "$uri:$IMAGE_TAG" -t "$uri:latest" "$context"
  docker push "$uri:$IMAGE_TAG"
  docker push "$uri:latest"
}

build_and_push backend "$BACKEND_ECR_URI" "$SCRIPT_DIR/application/backend"
build_and_push frontend "$FRONTEND_ECR_URI" "$SCRIPT_DIR/application/frontend"

echo ""
echo "=== Pushed ==="
echo "  $BACKEND_ECR_URI:$IMAGE_TAG"
echo "  $FRONTEND_ECR_URI:$IMAGE_TAG"
