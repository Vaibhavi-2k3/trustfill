---
doc_id: arch-001
title: Cloud Architecture & Resilience Overview
doc_type: architecture_doc
version: 1.8
effective_date: 2026-08-01
status: active
owner: Infrastructure Team (infra@cloudvault.ai)
---

# Cloud Architecture & Resilience Overview (v1.8)

## 1. Cloud Hosting & Network Isolation
CloudVault AI runs exclusively on **Amazon Web Services (AWS)** in SOC 2 and ISO 27001 certified data centers.
- Production workloads operate in isolated **Virtual Private Clouds (VPCs)** with strict separation between production, staging, and development environments.
- Private subnets host databases and internal microservices; only TLS-terminating Application Load Balancers and AWS WAF sit in public subnets.
- Logical **tenant isolation** is enforced at the database query layer using scoped `tenant_id` row-level security policies (PostgreSQL RLS) plus encrypted per-tenant storage prefixes.

## 2. Backups, Disaster Recovery & Business Continuity
- Automated **daily full backups** and continuous write-ahead log (WAL) streaming enable Point-in-Time Recovery (PITR) across our primary PostgreSQL cluster.
- Backups are replicated cross-region to an encrypted AWS backup region and verified via automated restore tests every quarter.
- **Recovery Point Objective (RPO):** 1 hour (continuous WAL archiving reduces typical loss to under 5 minutes).
- **Recovery Time Objective (RTO):** 4 hours for core platform restoration.
- CloudVault AI guarantees **99.9% uptime SLA** for Business and Enterprise tiers (public status page updated in real time).

## 3. Software Development Lifecycle (SDLC)
- All code changes require peer review (minimum 1 approving engineer; 2 for security-sensitive modules) and passing automated CI tests before merging.
- Production deployments use automated blue/green or canary rollouts with instant rollback capability.
- Secrets are stored exclusively in AWS Secrets Manager—never committed to source repositories—and rotated automatically.

## 4. Physical Security
CloudVault AI does not operate physical servers or on-premises data centers. Physical security (biometric access, 24/7 CCTV, redundant power, fire suppression) is managed by AWS under its SOC 2 Type II and ISO 27001 attestations. Corporate offices require badge access and visitor escort logs.

## 5. Dedicated Single-Tenant / BYOK Architecture
Enterprise customers may request dedicated database instances or Customer-Managed Encryption Keys (AWS KMS BYOK). BYOK is available on Enterprise Custom plans; exact annual pricing and deployment timelines require review by Solutions Engineering before quoting in a security addendum.
