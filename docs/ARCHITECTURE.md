# Architecture

This page shows what the `aws-prod` branch deploys. GitHub renders the diagrams below from Mermaid source, so they stay editable in plain text.

## 1. AWS infrastructure and runtime

```mermaid
flowchart TB
    user([User browser])

    subgraph aws["AWS account · ap-south-1"]
        ecr[("Amazon ECR<br/>observability-backend<br/>observability-frontend")]
        cp["EKS control plane<br/>observability-eks · K8s 1.36<br/>public + private endpoint"]

        subgraph vpc["VPC 10.0.0.0/16 · Terraform"]
            subgraph public["Public subnets · AZ a + b"]
                alb["Application Load Balancer<br/>internet-facing · HTTP :80"]
                nat["NAT gateway (single)"]
            end

            subgraph private["Private subnets · AZ a + b"]
                subgraph nodes["Managed node group · CloudFormation<br/>2-3 × m7i-flex.large · AL2023"]
                    subgraph ns_obs["namespace: observability"]
                        fe["frontend Deployment<br/>nginx :80 · HPA 2-6"]
                        be["backend Deployment<br/>Node.js + prom-client :5000 · HPA 2-6"]
                    end
                    subgraph ns_mon["namespace: monitoring"]
                        prom["Prometheus v2.54<br/>7d retention"]
                        graf["Grafana 11.2<br/>SRE dashboard"]
                    end
                    subgraph ns_argo["namespace: argocd"]
                        argo["Argo CD"]
                    end
                    subgraph ns_kube["namespace: kube-system"]
                        lbc["AWS Load Balancer Controller<br/>IRSA role"]
                    end
                end
            end
        end
    end

    user -->|"HTTP"| alb
    alb -->|"/ (target-type ip)"| fe
    alb -->|"/api"| be
    fe -.->|"nginx proxy /api/"| be
    lbc -->|"creates and manages"| alb
    prom -->|"scrape /metrics every 10s"| be
    graf -->|"PromQL"| prom
    nodes -->|"pull images<br/>(node role: ECR read-only)"| ecr
    nodes -->|"egress"| nat
    nodes --- cp
```

| Layer | Tool | Source |
|---|---|---|
| VPC, subnets, NAT, ECR, IAM roles | Terraform | `terraform/` |
| EKS cluster, add-ons, node group | CloudFormation | `cloudformation/observability-eks.yaml` |
| AWS Load Balancer Controller | Helm + AWS CLI | `scripts/install-lb-controller.sh` |
| App workloads, HPA, Ingress | Argo CD (`observability-platform`) | `k8s/manifests/` (excludes `monitoring/`) |
| Prometheus and Grafana | Argo CD (`monitoring-platform`) | `k8s/manifests/monitoring/` (Kustomize) |

## 2. Delivery pipeline (CI + GitOps)

```mermaid
flowchart LR
    dev([Developer]) -->|"git push to aws-prod<br/>(application/**)"| gh["GitHub repo"]

    subgraph gha["GitHub Actions · deploy.yml"]
        build["docker build<br/>backend + frontend"]
        push["push to ECR<br/>tag prod-RUN-SHA + latest"]
        bump["sed new image tag into<br/>k8s/manifests/*/deployment.yaml"]
        commit["commit [skip ci]<br/>push to aws-prod"]
        build --> push --> bump --> commit
    end

    gh --> build
    push --> ecr[("Amazon ECR")]
    commit --> gh

    subgraph eks["EKS cluster"]
        argo["Argo CD<br/>polls every 30s"]
        app["observability-platform<br/>auto-sync · prune · self-heal"]
        mon["monitoring-platform<br/>auto-sync · prune · self-heal"]
        argo --> app
        argo --> mon
    end

    gh -->|"watches aws-prod"| argo
    app -->|"rolling update<br/>maxUnavailable 0"| pods["frontend + backend pods"]
    pods -->|"pull new tag"| ecr
```

## 3. Request flow

1. The browser calls the ALB on port 80.
2. The ALB sends `/api/*` straight to backend pod IPs and every other path to frontend pod IPs.
3. The frontend serves `index.html`. Its buttons call `/api/status/<code>`.
4. The backend returns the requested HTTP status and increments `http_requests_total{status=...}`.
5. Prometheus scrapes the backend every 10 seconds; the Grafana SRE dashboard shows request rate and 4xx/5xx error rates.
