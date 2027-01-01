import ExcelJS from 'exceljs';
import path from 'node:path';
import fs from 'node:fs';

const outDir = path.resolve(process.cwd(), 'data', 'sample_questionnaires');
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, 'enterprise_security_questionnaire.xlsx');

const rows = [
  {
    id: 'SEC-01',
    category: 'Compliance',
    question: 'Does your organization hold an active SOC 2 Type II certification, and what is your ISO 27001 status?',
    priority: 'High',
  },
  {
    id: 'SEC-02',
    category: 'Encryption',
    question: 'How is customer data encrypted at rest and in transit? Are TLS 1.0 and 1.1 disabled?',
    priority: 'High',
  },
  {
    id: 'SEC-03',
    category: 'Data Retention',
    question: 'How long do you retain application logs, audit trail logs, and deleted customer workspace data?',
    priority: 'High',
  },
  {
    id: 'SEC-04',
    category: 'Incident Response',
    question: 'What is your breach notification SLA if customer personal data is impacted in a confirmed security incident?',
    priority: 'High',
  },
  {
    id: 'SEC-05',
    category: 'Access Control',
    question: 'Do you support SAML 2.0 SSO, SCIM 2.0 automated deprovisioning, and enforce MFA for employees?',
    priority: 'High',
  },
  {
    id: 'SEC-06',
    category: 'Vulnerability Management',
    question: 'How often do you perform third-party penetration testing, and what are your remediation SLAs for critical and high vulnerabilities?',
    priority: 'High',
  },
  {
    id: 'SEC-07',
    category: 'Privacy & Subprocessors',
    question: 'How much advance notice do you provide before adding new subprocessors, and who hosts your infrastructure?',
    priority: 'Medium',
  },
  {
    id: 'SEC-08',
    category: 'AI Privacy',
    question: 'Do you train any shared or foundational AI models on customer data, prompts, or uploaded documents?',
    priority: 'High',
  },
  {
    id: 'SEC-09',
    category: 'Business Continuity',
    question: 'What are your backup frequency, RPO, RTO, and uptime SLA commitments?',
    priority: 'Medium',
  },
  {
    id: 'SEC-10',
    category: 'Data Residency',
    question: 'Do you comply with GDPR and CCPA, and can enterprise customers choose EU data residency?',
    priority: 'Medium',
  },
  {
    id: 'SEC-11',
    category: 'Architecture',
    question: 'How do you isolate customer tenants and separate production from staging/development environments?',
    priority: 'Medium',
  },
  {
    id: 'SEC-12',
    category: 'Endpoint & HR',
    question: 'Do you conduct background checks on employees and enforce disk encryption and EDR on corporate laptops?',
    priority: 'Medium',
  },
  {
    id: 'SEC-13',
    category: 'API Security',
    question: 'How are your REST APIs authenticated and how do customers verify outbound webhook signatures?',
    priority: 'Medium',
  },
  {
    id: 'SEC-14',
    category: 'Insurance & Governance',
    question: 'Do you maintain a bug bounty or vulnerability disclosure program and cyber liability insurance?',
    priority: 'Low',
  },
  {
    id: 'SEC-15',
    category: 'Healthcare / HIPAA',
    question: 'Will you sign a HIPAA Business Associate Agreement (BAA) for processing protected health information (PHI)?',
    priority: 'High',
  },
  {
    id: 'SEC-16',
    category: 'Commercial / BYOK',
    question: 'What is the exact annual cost and deployment timeline for dedicated single-tenant VPC hosting with AWS KMS BYOK?',
    priority: 'Medium',
  },
  {
    id: 'SEC-17',
    category: 'Compliance',
    question: 'Do you currently hold FedRAMP Moderate or High authorization for U.S. federal agency workloads?',
    priority: 'High',
  },
  {
    id: 'SEC-18',
    category: 'Payments',
    question: 'Do you store credit card numbers directly and how do you handle PCI DSS compliance?',
    priority: 'Low',
  },
];

async function main() {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Enterprise Buyer Security Team';
  wb.created = new Date('2026-12-15');

  const sheet = wb.addWorksheet('Security Questionnaire');
  sheet.columns = [
    { header: 'ID', key: 'id', width: 10 },
    { header: 'Category', key: 'category', width: 24 },
    { header: 'Question', key: 'question', width: 72 },
    { header: 'Priority', key: 'priority', width: 12 },
    { header: 'Vendor Response', key: 'response', width: 42 },
  ];

  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E293B' },
  };
  sheet.getRow(1).height = 24;

  for (const r of rows) {
    const row = sheet.addRow({ ...r, response: '' });
    row.alignment = { vertical: 'top', wrapText: true };
  }

  await wb.xlsx.writeFile(outPath);
  console.log(`Generated sample questionnaire: ${outPath} (${rows.length} questions)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
