#!/bin/bash
# ==============================================================================
# Registers the ArgoCD Application for the monitoring stack
# (scripts/install-monitoring-argocd.sh)
# ==============================================================================
# Run after scripts/install-argocd.sh. ArgoCD renders k8s/manifests/monitoring
# with Kustomize and keeps Prometheus & Grafana in sync with Git.
#
# Usage: ./scripts/install-monitoring-argocd.sh [git-branch] [repo-url]
# ==============================================================================

set -euo pipefail

export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL="*"

if ! kubectl get namespace argocd >/dev/null 2>&1; then
  echo "ERROR: namespace 'argocd' not found. Run scripts/install-argocd.sh first." >&2
  exit 1
fi

echo ""
echo "Registering ArgoCD Application 'monitoring-platform'..."

GIT_BRANCH="${1:-aws-prod}"
REPO_URL="${2:-https://github.com/AbhishekChoudhary23/aws-kubernetes-project.git}"

echo "=== Bootstrapping Monitoring ArgoCD GitOps Engine ==="
echo "Target Branch: $GIT_BRANCH"
echo "Repo URL:      $REPO_URL"

kubectl apply -f - <<EOF
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: monitoring-platform
  namespace: argocd
  finalizers:
    - resources-finalizer.argocd.argoproj.io
spec:
  project: default
  source:
    repoURL: ${REPO_URL}
    targetRevision: ${GIT_BRANCH}
    path: k8s/manifests/monitoring
  destination:
    server: https://kubernetes.default.svc
    namespace: monitoring
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
      - CreateNamespace=true
      - ServerSideApply=true
EOF