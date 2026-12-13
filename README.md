# AWS EKS Observability Project (Amazon ECR + Terraform + CloudFormation + Kubernetes)

## Architecture Overview

![AWS architecture diagram](docs/architecture.svg)

The interactive source is [diagram.html](diagram.html), which also describes the request and delivery flows. Open it in a browser. After editing it, regenerate `docs/architecture.svg` so this image stays in sync.

- **Infrastructure Layer (`terraform/`)**: Provisions the AWS VPC, public/private subnets across 2 Availability Zones, NAT Gateway, Amazon ECR repositories (`observability-backend` and `observability-frontend`), and least-privilege IAM roles (`eks-cluster-role` and `eks-node-role`).
- **EKS Cluster Layer (`cloudformation/observability-eks.yaml`)**: Provisions the Amazon EKS control plane, control plane security group, pre-node networking add-ons (`vpc-cni`, `kube-proxy`, `eks-pod-identity-agent`), managed node group (`AL2023_x86_64_STANDARD`), post-node add-ons (`coredns`, `eks-node-monitoring-agent`), and the `AWSLoadBalancerControllerIAMPolicy`.
- **Container Registry (Amazon ECR)**: Application images are stored in Amazon ECR (`<account-id>.dkr.ecr.<region>.amazonaws.com/observability-backend` and `observability-frontend`). Because the EKS Worker Node IAM Role includes `AmazonEC2ContainerRegistryReadOnly`, nodes pull images natively from ECR without requiring Kubernetes `imagePullSecrets`.
- **Kubernetes Workloads (`k8s/manifests/`)**: Production-hardened deployments, ClusterIP services, HorizontalPodAutoscalers, and an AWS ALB Ingress resource routing `/api` to the Node.js backend and `/` to the Nginx frontend.

## Step-by-Step Deployment

### 1. Provision Base Network, ECR & IAM via Terraform
```bash
cd terraform
cp backend.hcl.example backend.hcl   # set your state bucket name
terraform init -backend-config=backend.hcl
terraform apply
```

### 2. Build & Push Images to Amazon ECR
```bash
./build-push-img-to-ecr.sh
```
Each image is pushed with an immutable git-SHA tag plus `latest`. Pass an explicit tag as the first argument to override.

### 3. Provision EKS Cluster via CloudFormation
```bash
aws cloudformation deploy \
  --template-file cloudformation/observability-eks.yaml \
  --stack-name observability-eks-stack \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
    VpcId=$(terraform -chdir=terraform output -raw vpc_id) \
    PublicSubnet1=$(terraform -chdir=terraform output -json public_subnet_ids | jq -r '.[0]') \
    PublicSubnet2=$(terraform -chdir=terraform output -json public_subnet_ids | jq -r '.[1]') \
    PrivateSubnet1=$(terraform -chdir=terraform output -json private_subnet_ids | jq -r '.[0]') \
    PrivateSubnet2=$(terraform -chdir=terraform output -json private_subnet_ids | jq -r '.[1]') \
    ClusterRoleArn=$(terraform -chdir=terraform output -raw eks_cluster_role_arn) \
    NodeRoleArn=$(terraform -chdir=terraform output -raw eks_node_role_arn)
```

### 4. Deploy Kubernetes Manifests on EKS
```bash
aws eks update-kubeconfig --region ap-south-1 --name observability-eks
./scripts/install-lb-controller.sh observability-eks ap-south-1
kubectl apply -f k8s/manifests/namespace.yaml
kubectl apply -f k8s/manifests/backend/
kubectl apply -f k8s/manifests/frontend/
kubectl apply -f k8s/manifests/ingress.yaml
kubectl apply -k k8s/manifests/monitoring
```

For GitOps instead of manual `kubectl apply`, run `./scripts/install-argocd.sh` then `./scripts/install-monitoring-argocd.sh`.

## Reliability & Observability
- **SLO**: 99% of backend requests succeed (non-5xx) over 30 days. Multi-window burn-rate alerts live in `k8s/manifests/monitoring/prometheus/alert-rules.yml`.
- **Metrics**: the backend exposes RED metrics (`http_requests_total`, `http_request_duration_seconds`) and structured JSON logs.
- **Availability**: PodDisruptionBudgets, zone/node topology spread, HPA-owned replica counts, and a `preStop` drain plus readiness-aware graceful shutdown for zero-downtime rollouts.
- **Hardening**: containers run non-root with a read-only root filesystem and all Linux capabilities dropped.
- **CI**: `.github/workflows/ci.yml` runs unit tests, ShellCheck, hadolint, `terraform validate`, kubeconform, and `promtool` on every pull request.

## Teardown
```bash
./destroy-all.sh                # prompts for the cluster name before deleting
./destroy-all.sh --destroy-ecr  # also removes ECR repositories
```
