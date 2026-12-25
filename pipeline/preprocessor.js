const MAX_CLEANED_TOTAL_CHARS = 14000;

const BOT_PROTECTION_PATTERNS = [
  /checking your browser before accessing/i,
  /just a moment\.\.\./i,
  /enable javascript and cookies to continue/i,
  /attention required!\s*\|\s*cloudflare/i,
  /verify you are human/i,
  /access denied.*cloudflare/i,
  /pardon our interruption/i,
];

const COOKIE_BANNER_LINE = /^(accept all cookies|reject all|cookie settings|we use cookies|manage preferences|privacy preference|got it|i agree)$/i;

/**
 * Clean and normalize extracted text, stripping cookie banners and repeated lines.
 */
function cleanText(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';

  const lines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0 && !COOKIE_BANNER_LINE.test(l));

  const deduped = [];
  let prev = '';
  for (const line of lines) {
    if (line !== prev) {
      deduped.push(line);
      prev = line;
    }
  }

  return deduped.join('\n');
}

/**
 * Classify permanent vs transient technical failures.
 */
function classifyTechnicalFailure(scraped) {
  const status = scraped.httpStatus;
  const errMsg = (scraped.error?.message || '').toLowerCase();

  if (scraped.error && !scraped.primaryPage) {
    if (
      errMsg.includes('err_name_not_resolved') ||
      errMsg.includes('enotfound') ||
      errMsg.includes('err_address_unreachable')
    ) {
      return {
        usable: false,
        technicalStatus: 'FAILED_PERMANENT',
        technicalFailureReason: `DNS_OR_HOST_UNREACHABLE: ${scraped.error.message}`,
      };
    }

    return {
      usable: false,
      technicalStatus: 'FAILED_TRANSIENT',
      technicalFailureReason: `NAVIGATION_TIMEOUT_OR_NETWORK: ${scraped.error.message}`,
    };
  }

  if (status !== null && status >= 400) {
    if (status === 404 || status === 410 || status === 400) {
      return {
        usable: false,
        technicalStatus: 'FAILED_PERMANENT',
        technicalFailureReason: `HTTP_PERMANENT_ERROR_${status}`,
      };
    }
    return {
      usable: false,
      technicalStatus: 'FAILED_TRANSIENT',
      technicalFailureReason: `HTTP_TRANSIENT_OR_BLOCKED_${status}`,
    };
  }

  const primaryText = scraped.primaryPage?.visibleText || '';
  const primaryTitle = scraped.primaryPage?.title || '';
  const combined = `${primaryTitle}\n${primaryText}`;

  if (
    primaryText.trim().length < 400 &&
    BOT_PROTECTION_PATTERNS.some((re) => re.test(combined))
  ) {
    return {
      usable: false,
      technicalStatus: 'FAILED_TRANSIENT',
      technicalFailureReason: 'BOT_PROTECTION_OR_CAPTCHA_CHALLENGE',
    };
  }

  if (primaryText.trim().length < 60 && (scraped.discoveredPages || []).length === 0) {
    return {
      usable: false,
      technicalStatus: 'FAILED_TRANSIENT',
      technicalFailureReason: 'INSUFFICIENT_VISIBLE_CONTENT',
    };
  }

  return {
    usable: true,
    technicalStatus: 'OK',
    technicalFailureReason: null,
  };
}

/**
 * Filter links that carry publishing/editorial/contact signal.
 */
function extractHighSignalLinks(pageData) {
  const signalRe = /(write|guest|contribut|submit|editorial|blog|article|news|pitch|contact|about|mailto:)/i;
  return (pageData.links || [])
    .filter((l) => signalRe.test(`${l.text} ${l.href}`))
    .slice(0, 40)
    .map((l) => ({
      text: l.text,
      href: l.href,
      sourceUrl: pageData.sourceUrl,
    }));
}

/**
 * Prepare a single scraped website record into a clean, source-tagged JSON structure.
 */
export function preprocessSite(scraped) {
  const tech = classifyTechnicalFailure(scraped);

  if (!tech.usable || !scraped.primaryPage) {
    return {
      id: scraped.id,
      originalIndex: scraped.originalIndex,
      rawInput: scraped.rawInput,
      url: scraped.url,
      finalUrl: scraped.finalUrl || scraped.url,
      domain: scraped.domain,
      domainGroup: scraped.domainGroup,
      domainGroupSize: scraped.domainGroupSize || 1,
      isRootDomain: Boolean(scraped.isRootDomain),
      httpStatus: scraped.httpStatus,
      redirected: Boolean(scraped.redirected),
      usable: false,
      technicalStatus: tech.technicalStatus,
      technicalFailureReason: tech.technicalFailureReason,
      discoveredSourceUrls: [],
      content: null,
    };
  }

  const pages = [
    ...(scraped.discoveredPages || []), // Prioritize discovered publishing/blog pages first
    scraped.primaryPage,
  ];

  const allEmails = [];
  const emailSeen = new Set();
  const highSignalLinks = [];
  const pageContents = [];
  let remainingChars = MAX_CLEANED_TOTAL_CHARS;

  for (const pg of pages) {
    for (const email of pg.emails || []) {
      if (!emailSeen.has(email)) {
        emailSeen.add(email);
        allEmails.push({ email, sourceUrl: pg.sourceUrl });
      }
    }

    highSignalLinks.push(...extractHighSignalLinks(pg));

    const cleaned = cleanText(pg.visibleText);
    const slice = remainingChars > 0 ? cleaned.slice(0, remainingChars) : '';
    remainingChars = Math.max(0, remainingChars - slice.length);

    pageContents.push({
      sourceUrl: pg.sourceUrl,
      httpStatus: pg.httpStatus,
      title: pg.title,
      meta: pg.meta,
      headings: (pg.headings || []).slice(0, 25),
      cleanedText: slice,
    });
  }

  const discoveredSourceUrls = (scraped.discoveredPages || []).map((p) => p.sourceUrl);

  return {
    id: scraped.id,
    originalIndex: scraped.originalIndex,
    rawInput: scraped.rawInput,
    url: scraped.url,
    finalUrl: scraped.finalUrl,
    domain: scraped.domain,
    domainGroup: scraped.domainGroup,
    domainGroupSize: scraped.domainGroupSize || 1,
    isRootDomain: Boolean(scraped.isRootDomain),
    httpStatus: scraped.httpStatus,
    redirected: Boolean(scraped.redirected),
    usable: true,
    technicalStatus: 'OK',
    technicalFailureReason: null,
    discoveredSourceUrls,
    content: {
      title: scraped.primaryPage.title,
      meta: scraped.primaryPage.meta,
      emails: allEmails,
      highSignalLinks: highSignalLinks.slice(0, 50),
      pages: pageContents,
    },
  };
}

export function preprocessBatch(scrapedBatch) {
  return scrapedBatch.map(preprocessSite);
}
