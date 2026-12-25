import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateEligibility } from '../../pipeline/eligibility.js';

const usableSite = {
  id: 'site_001',
  originalIndex: 0,
  rawInput: 'https://blogsite.com',
  url: 'https://blogsite.com/',
  finalUrl: 'https://blogsite.com/',
  domain: 'blogsite.com',
  domainGroup: 'blogsite.com',
  domainGroupSize: 1,
  httpStatus: 200,
  redirected: false,
  usable: true,
  technicalStatus: 'OK',
  technicalFailureReason: null,
  discoveredSourceUrls: ['https://blogsite.com/write-for-us'],
  content: {
    title: 'BlogSite',
    meta: {},
    emails: [{ email: 'editor@blogsite.com', sourceUrl: 'https://blogsite.com/write-for-us' }],
    highSignalLinks: [
      { text: 'Write for us', href: 'https://blogsite.com/write-for-us', sourceUrl: 'https://blogsite.com/' },
    ],
    pages: [
      {
        sourceUrl: 'https://blogsite.com/write-for-us',
        title: 'Write For Us',
        meta: {},
        headings: [{ tag: 'h1', text: 'Guest Post Guidelines' }],
        cleanedText: 'We welcome guest posts. Email your pitch to editor@blogsite.com.',
      },
    ],
  },
};

test('approves YES when evidence is verified and confidence >= 70', () => {
  const res = evaluateEligibility(usableSite, {
    aiOk: true,
    prediction: {
      websiteDescription: 'Tech publication',
      websiteCategory: 'Tech Blog',
      eligibilityPrediction: 'YES',
      publishingMethod: 'GUEST POST',
      evidence: [
        {
          sourceType: 'text',
          sourceUrl: 'https://blogsite.com/write-for-us',
          excerpt: 'We welcome guest posts',
        },
      ],
      editorialEmail: 'editor@blogsite.com',
      reasoning: 'Explicit guest post guidelines found.',
      confidenceScore: 88,
    },
  });

  assert.equal(res.finalEligibility, 'YES');
  assert.equal(res.verifiedEvidenceCount, 1);
});

test('downgrades YES to UNCERTAIN when evidence is hallucinated', () => {
  const res = evaluateEligibility(usableSite, {
    aiOk: true,
    prediction: {
      websiteDescription: 'Tech publication',
      websiteCategory: 'Tech Blog',
      eligibilityPrediction: 'YES',
      publishingMethod: 'GUEST POST',
      evidence: [
        {
          sourceType: 'text',
          sourceUrl: 'https://blogsite.com/write-for-us',
          excerpt: 'Pay $500 via our portal for instant publishing',
        },
      ],
      editorialEmail: null,
      reasoning: 'Hallucinated claim.',
      confidenceScore: 90,
    },
  });

  assert.equal(res.finalEligibility, 'UNCERTAIN');
  assert.ok(res.rejectionReasons.includes('NO_VERIFIED_EVIDENCE_FOR_YES'));
});

test('classifies transient failure as UNCERTAIN and permanent failure as NO', () => {
  const transient = evaluateEligibility(
    { ...usableSite, usable: false, technicalStatus: 'FAILED_TRANSIENT', technicalFailureReason: 'BOT_PROTECTION_OR_CAPTCHA_CHALLENGE' },
    null
  );
  assert.equal(transient.finalEligibility, 'UNCERTAIN');

  const permanent = evaluateEligibility(
    { ...usableSite, usable: false, technicalStatus: 'FAILED_PERMANENT', technicalFailureReason: 'HTTP_PERMANENT_ERROR_404' },
    null
  );
  assert.equal(permanent.finalEligibility, 'NO');
});

test('overrides to NO when explicit negative guest-post policy exists', () => {
  const negSite = {
    ...usableSite,
    content: {
      ...usableSite.content,
      pages: [
        {
          sourceUrl: 'https://blogsite.com/',
          title: 'BlogSite',
          meta: {},
          headings: [],
          cleanedText: 'Please note: we do not accept guest posts or unsolicited articles.',
        },
      ],
    },
  };

  const res = evaluateEligibility(negSite, {
    aiOk: true,
    prediction: {
      websiteDescription: 'Tech blog',
      websiteCategory: 'Blog',
      eligibilityPrediction: 'YES',
      publishingMethod: 'GUEST POST',
      evidence: [{ sourceType: 'link', sourceUrl: 'https://blogsite.com/', excerpt: 'Write for us' }],
      editorialEmail: null,
      reasoning: 'Found link.',
      confidenceScore: 80,
    },
  });

  assert.equal(res.finalEligibility, 'NO');
  assert.ok(res.rejectionReasons.includes('NEGATIVE_PUBLISHING_POLICY'));
});
