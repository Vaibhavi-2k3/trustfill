---
doc_id: trust-001
title: Trust Center Public FAQ
doc_type: trust_center
version: 1.5
effective_date: 2026-09-20
status: active
owner: Security Team (trust@cloudvault.ai)
---

# Trust Center Public FAQ (v1.5)

## Q: Do you operate a vulnerability disclosure or bug bounty program?
Yes. CloudVault AI operates a public Vulnerability Disclosure Program (VDP) with safe-harbor terms (`security@cloudvault.ai`, acknowledged within 24 hours) and a private invite-only bug bounty program hosted on **HackerOne** with rewards up to $5,000 for critical findings.

## Q: What cyber insurance coverage do you maintain?
CloudVault AI carries **$5 million** in Cyber Liability & Technology E&O insurance coverage, reviewed annually at renewal. A Certificate of Insurance (COI) is available upon request under NDA.

## Q: How do you secure API integrations and webhooks?
All REST API endpoints require bearer tokens or OAuth 2.0 scoped credentials with fine-grained permissions and configurable rate limiting. Outbound webhooks are signed using **HMAC-SHA256** headers with replay-protection timestamps so customers can verify payload authenticity.

## Q: How are customer employees onboarded and offboarded?
When a customer removes a user via SCIM 2.0 or the Admin Console, active sessions and API tokens scoped to that user are revoked within **5 minutes**. For CloudVault AI internal employees, offboarding immediately revokes SSO, VPN, GitHub, and cloud access on the same day.

## Q: Do you support PCI DSS?
CloudVault AI does not store, process, or transmit raw credit card numbers. All billing and cardholder data is handled exclusively by **Stripe** (a PCI DSS Level 1 certified service provider).
