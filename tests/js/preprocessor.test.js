import test from 'node:test';
import assert from 'node:assert/strict';
import { preprocessSite } from '../../pipeline/preprocessor.js';

test('separates permanent HTTP 404 failure', () => {
  const out = preprocessSite({
    id: 'site_001',
    originalIndex: 0,
    url: 'https://example.com/missing',
    finalUrl: 'https://example.com/missing',
    domain: 'example.com',
    domainGroup: 'example.com',
    httpStatus: 404,
    accessible: false,
    error: null,
    primaryPage: { visibleText: 'Not found', title: '404', headings: [], links: [], emails: [], meta: {} },
    discoveredPages: [],
  });
  assert.equal(out.usable, false);
  assert.equal(out.technicalStatus, 'FAILED_PERMANENT');
});

test('separates transient Cloudflare bot challenge', () => {
  const out = preprocessSite({
    id: 'site_002',
    originalIndex: 1,
    url: 'https://protected.com',
    finalUrl: 'https://protected.com',
    domain: 'protected.com',
    domainGroup: 'protected.com',
    httpStatus: 200,
    accessible: true,
    error: null,
    primaryPage: {
      title: 'Just a moment...',
      visibleText: 'Checking your browser before accessing protected.com. Enable JavaScript and cookies to continue.',
      headings: [],
      links: [],
      emails: [],
      meta: {},
    },
    discoveredPages: [],
  });
  assert.equal(out.usable, false);
  assert.equal(out.technicalStatus, 'FAILED_TRANSIENT');
  assert.equal(out.technicalFailureReason, 'BOT_PROTECTION_OR_CAPTCHA_CHALLENGE');
});

test('cleans cookie banners and preserves discovered sourceUrls', () => {
  const out = preprocessSite({
    id: 'site_003',
    originalIndex: 2,
    url: 'https://blogsite.com',
    finalUrl: 'https://blogsite.com/',
    domain: 'blogsite.com',
    domainGroup: 'blogsite.com',
    isRootDomain: true,
    httpStatus: 200,
    accessible: true,
    error: null,
    primaryPage: {
      sourceUrl: 'https://blogsite.com/',
      httpStatus: 200,
      title: 'BlogSite',
      meta: { description: 'Tech blog' },
      headings: [{ tag: 'h1', text: 'Welcome' }],
      links: [{ text: 'Write for us', href: 'https://blogsite.com/write-for-us' }],
      emails: [],
      visibleText: 'Accept all cookies\nWelcome to BlogSite\nWelcome to BlogSite\nRead our articles.',
    },
    discoveredPages: [
      {
        sourceUrl: 'https://blogsite.com/write-for-us',
        httpStatus: 200,
        title: 'Write For Us',
        meta: {},
        headings: [{ tag: 'h1', text: 'Guest Post Guidelines' }],
        links: [],
        emails: ['editor@blogsite.com'],
        visibleText: 'Submit your guest post to editor@blogsite.com.',
      },
    ],
  });

  assert.equal(out.usable, true);
  assert.equal(out.technicalStatus, 'OK');
  assert.deepEqual(out.discoveredSourceUrls, ['https://blogsite.com/write-for-us']);
  assert.equal(out.content.emails[0].email, 'editor@blogsite.com');
  assert.ok(!out.content.pages[1].cleanedText.includes('Accept all cookies'));
});
