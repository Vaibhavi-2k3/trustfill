---
doc_id: pol-sec-001
title: Information Security Policy
doc_type: security_policy
version: 2.1
effective_date: 2026-09-15
status: active
supersedes: pol-sec-001@1.4
owner: Security Team (security@cloudvault.ai)
---

# Information Security Policy (v2.1)

## 1. Compliance & Certifications
CloudVault AI maintains an active **SOC 2 Type II** attestation audited annually by an independent CPA firm (Sensiba LLP). Our most recent SOC 2 Type II audit covers the 12-month period ending July 31, 2026, with zero material exceptions. Customers and qualified prospects may request the full report under NDA through our Trust Center.

CloudVault AI is also aligned with **ISO 27001:2022** controls, with formal ISO 27001 certification targeted for Q2 2027. We do **not** currently hold FedRAMP authorization.

## 2. Encryption Standards
All customer data is encrypted **at rest using AES-256** (managed via AWS KMS with automatic annual key rotation). All data **in transit is encrypted using TLS 1.3** (with TLS 1.2 as the minimum fallback for legacy webhooks; TLS 1.0 and 1.1 are strictly disabled).

Database backups, object storage buckets, and internal service-to-service traffic are encrypted end-to-end.

## 3. Data Retention & Log Retention
Effective September 15, 2026 (v2.1 policy update):
- **Application & infrastructure logs** are retained for **30 days** in hot storage (reduced from 90 days in v1.4) and archived encrypted in cold storage for **1 year** solely for security auditing.
- **Customer workspace data** is retained for the duration of the active subscription. Upon written termination or deletion request, production customer data is permanently purged within **30 days**, and residual encrypted backups cycle out within **60 days**.
- **Audit trail logs** (SSO events, admin permission changes, document exports) are retained for **1 year**.

## 4. Identity, Access Control & Authentication
CloudVault AI enforces **Role-Based Access Control (RBAC)** with least-privilege defaults across all production systems and customer workspaces.
- Enterprise plans support **SAML 2.0 Single Sign-On (SSO)** (Okta, Microsoft Entra ID, Google Workspace, OneLogin) and **SCIM 2.0** automated provisioning/deprovisioning.
- **Multi-Factor Authentication (MFA)** is mandatory for 100% of CloudVault AI employees and production access (phishing-resistant FIDO2/WebAuthn hardware keys required for infrastructure engineers). Workspace admins can enforce mandatory MFA for all customer users.
- Production SSH access is disabled; engineers use short-lived, audited, zero-trust session certificates expiring after 4 hours.

## 5. Incident Response & Breach Notification
CloudVault AI maintains a documented Incident Response Plan (IRP) tested via tabletop exercises twice per year.
- In the event of a confirmed security breach affecting customer personal or confidential data, CloudVault AI notifies impacted customers **within 48 hours** of confirmation (updated from 72 hours in v1.4) via email to the registered security contact and our Trust Center status banner.
- Severity 1 (Critical) production incidents have a **15-minute** internal engineering acknowledgement SLA and 24/7 on-call coverage.

## 6. Vulnerability Management & Penetration Testing
- Independent third-party **penetration testing** is conducted **annually** (most recent test completed June 2026 by Bishop Fox). An executive summary letter of attestation is available under NDA.
- Automated SAST, dependency vulnerability scanning (SCA), and container image scanning run on every pull request in CI/CD.
- Critical vulnerabilities (CVSS >= 9.0) are remediated within **72 hours**; High vulnerabilities (CVSS 7.0–8.9) within **14 days**; Medium within **30 days**.

## 7. Endpoint Security & Background Checks
All employees undergo **criminal background checks** prior to employment (where permitted by local law) and complete annual security awareness and OWASP/phishing training. Company-issued laptops enforce full-disk encryption (FileVault / BitLocker), automatic screen lock after 5 minutes, MDM management (Jamf/Kandji), and CrowdStrike Falcon EDR.
