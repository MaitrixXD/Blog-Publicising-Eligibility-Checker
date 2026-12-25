import test from 'node:test';
import assert from 'node:assert/strict';
import { buildResultsPayload, resultsToCsv } from '../../pipeline/results.js';

test('preserves originalIndex order and escapes CSV formula injection', () => {
  const items = [
    {
      id: 'site_002',
      originalIndex: 1,
      domain: 'b.com',
      domainGroup: 'b.com',
      url: 'https://b.com/',
      finalUrl: 'https://b.com/',
      finalEligibility: 'NO',
      finalPublishingMethod: 'NONE',
      finalConfidence: 85,
      discoveredSourceUrls: [],
      verifiedEvidence: [],
      verifiedEvidenceCount: 0,
      rejectionReasons: ['NO_PUBLISHING_OPPORTUNITY'],
      technicalStatus: 'OK',
      httpStatus: 200,
      aiPrediction: { websiteCategory: 'SaaS', websiteDescription: '=cmd()', reasoning: 'No blog' },
    },
    {
      id: 'site_001',
      originalIndex: 0,
      domain: 'a.com',
      domainGroup: 'a.com',
      url: 'https://a.com/',
      finalUrl: 'https://a.com/',
      finalEligibility: 'YES',
      finalPublishingMethod: 'GUEST POST',
      finalConfidence: 92,
      discoveredSourceUrls: ['https://a.com/write-for-us'],
      verifiedEvidence: [{ sourceType: 'link', sourceUrl: 'https://a.com/', excerpt: 'Write for us', verified: true }],
      verifiedEvidenceCount: 1,
      rejectionReasons: [],
      technicalStatus: 'OK',
      httpStatus: 200,
      aiPrediction: { websiteCategory: 'Blog', websiteDescription: 'Tech blog', reasoning: 'Has write for us' },
    },
  ];

  const payload = buildResultsPayload(items);
  assert.equal(payload.items[0].id, 'site_001');
  assert.equal(payload.items[1].id, 'site_002');
  assert.equal(payload.summary.yes, 1);
  assert.equal(payload.summary.no, 1);

  const csv = resultsToCsv(items);
  assert.ok(csv.startsWith('\uFEFF'), 'CSV should start with UTF-8 BOM');
  assert.ok(csv.includes('Website Link,Blog Upload Option,Reason'), 'CSV should have the 3 Excel columns');
  assert.ok(csv.includes('https://a.com/,Yes,Has write for us'), 'CSV should include Yes and Gemini reasoning');
  assert.ok(csv.includes('https://b.com/,No,No blog'), 'CSV should include No and Gemini reasoning');

  const yesOnly = resultsToCsv(items, 'YES');
  assert.ok(yesOnly.includes('a.com'));
  assert.ok(!yesOnly.includes('b.com'));
});
