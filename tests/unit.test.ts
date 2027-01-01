import assert from 'node:assert/strict';
import test from 'node:test';
import { TTLCache } from '../server/cache.js';
import { computeBackoffMs } from '../server/queue.js';
import {
  extractDocumentSections,
  isSupportedKbFile,
  parseQuestionsFromDocument,
} from '../server/docParser.js';
import {
  hashPassword,
  signJwt,
  signWebhookPayload,
  validateEmail,
  validatePasswordPolicy,
  verifyJwt,
  verifyPassword,
  verifyWebhookSignature,
} from '../server/security.js';

test('email validation accepts valid addresses and rejects invalid ones', () => {
  assert.equal(validateEmail('owner@mybusiness.com'), true);
  assert.equal(validateEmail('bad-email'), false);
  assert.equal(validateEmail('missing@domain'), false);
});

test('password policy requires 6+ chars, uppercase, number, and @ or _', () => {
  assert.equal(validatePasswordPolicy('Abc@12').valid, true);
  assert.equal(validatePasswordPolicy('Shop_9').valid, true);
  assert.equal(validatePasswordPolicy('Demo@123').valid, true);
  // Too short (< 6)
  assert.equal(validatePasswordPolicy('Ab@1').valid, false);
  // Missing uppercase
  assert.equal(validatePasswordPolicy('abc@123').valid, false);
  // Missing number
  assert.equal(validatePasswordPolicy('Abc@def').valid, false);
  // Missing required symbol (@ or _) — e.g. only !
  assert.equal(validatePasswordPolicy('Abc!123').valid, false);
  assert.equal(validatePasswordPolicy('Abc123').valid, false);
});

test('scrypt password hashing verifies valid password and rejects invalid', () => {
  const hash = hashPassword('password123');
  assert.ok(hash.startsWith('scrypt$'));
  assert.equal(verifyPassword('password123', hash), true);
  assert.equal(verifyPassword('nope', hash), false);
});

test('JWT signs, verifies payload, and rejects tampered signature', () => {
  const token = signJwt({
    sub: 'usr-sec',
    email: 'security@cloudvault.ai',
    name: 'Ananya',
    role: 'security_lead',
  });
  const decoded = verifyJwt(token);
  assert.equal(decoded.role, 'security_lead');
  assert.throws(() => verifyJwt(`${token.slice(0, -2)}aa`));
});

test('HMAC-SHA256 webhook signer verifies and catches tampering', () => {
  const body = JSON.stringify({ eventType: 'run.finalized', runId: 'run-1' });
  const sig = signWebhookPayload(body);
  assert.equal(verifyWebhookSignature(body, sig), true);
  assert.equal(verifyWebhookSignature(JSON.stringify({ eventType: 'tampered' }), sig), false);
});

test('TTLCache performs O(1) LRU eviction and prefix invalidation', () => {
  const c = new TTLCache(2);
  assert.equal(c.get('missing'), undefined);
  c.set('rag:a', { hits: 1 }, 60);
  c.set('rag:b', { hits: 2 }, 60);
  assert.deepEqual(c.get('rag:a'), { hits: 1 });
  c.set('other:c', { hits: 3 }, 60);
  assert.equal(c.get('rag:b'), undefined);
  assert.equal(c.invalidatePrefix('rag:'), 1);
  assert.equal(c.get('rag:a'), undefined);
});

test('queue exponential backoff grows and caps at 30s', () => {
  assert.equal(computeBackoffMs(1, 500), 500);
  assert.equal(computeBackoffMs(2, 500), 1000);
  assert.equal(computeBackoffMs(3, 500), 2000);
  assert.equal(computeBackoffMs(20, 500), 30_000);
});

test('multi-format document parser supports PDF, DOCX, HTML, JSON, RTF, XML, TSV, and more', async () => {
  assert.equal(isSupportedKbFile('security_policy.pdf'), true);
  assert.equal(isSupportedKbFile('handbook.docx'), true);
  assert.equal(isSupportedKbFile('trust.html'), true);
  assert.equal(isSupportedKbFile('faq.json'), true);
  assert.equal(isSupportedKbFile('notes.rtf'), true);
  assert.equal(isSupportedKbFile('controls.xml'), true);
  assert.equal(isSupportedKbFile('past.tsv'), true);
  assert.equal(isSupportedKbFile('malware.exe'), false);

  const html = Buffer.from(
    '<html><head><style>body{color:red}</style></head><body><h2>Encryption</h2><p>All customer files are encrypted using AES-256 at rest.</p></body></html>'
  );
  const htmlSec = await extractDocumentSections(html, 'trust.html');
  assert.equal(htmlSec[0].heading, 'Encryption');
  assert.ok(htmlSec[0].text.includes('AES-256'));

  const json = Buffer.from(
    JSON.stringify([{ title: 'Backups', answer: 'We run daily automated backups replicated across two regions.' }])
  );
  const jsonSec = await extractDocumentSections(json, 'faq.json');
  assert.equal(jsonSec[0].heading, 'Backups');
  assert.ok(jsonSec[0].text.includes('daily automated backups'));

  const rtf = Buffer.from('{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}} Customer data is deleted within 30 days.\\par}');
  const rtfSec = await extractDocumentSections(rtf, 'policy.rtf');
  assert.ok(rtfSec[0].text.includes('deleted within 30 days'));

  const xml = Buffer.from('<policy><section>Access control requires MFA for every employee.</section></policy>');
  const xmlSec = await extractDocumentSections(xml, 'controls.xml');
  assert.ok(xmlSec[0].text.includes('MFA for every employee'));

  const txtRfp = Buffer.from('1. Do you encrypt data at rest?\n2. How often do you run backups?\n');
  const parsedQ = await parseQuestionsFromDocument(txtRfp, 'rfp.txt');
  assert.equal(parsedQ.rows.length, 2);
});
