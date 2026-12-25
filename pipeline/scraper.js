import { chromium } from 'playwright';

const PRIMARY_TIMEOUT_MS = 20000;
const INTERNAL_TIMEOUT_MS = 12000;
const SITE_DEADLINE_MS = 45000;
const MAX_RAW_TEXT_CHARS = 50000;
const MAX_INTERNAL_LINKS = 2;

const EXCLUDED_EXTENSIONS = /\.(pdf|png|jpe?g|gif|webp|svg|ico|zip|tar|gz|mp4|mp3|woff2?|css|js|xml|json)$/i;
const NOISE_PATH_SEGMENTS = /(\/login|\/signin|\/signup|\/register|\/cart|\/checkout|\/privacy|\/terms|\/cookie|\/wp-admin|\/feed)/i;

const TIER_1_KEYWORDS = [
  'write-for-us', 'write for us', 'guest-post', 'guest post', 'guest-author',
  'contribute', 'submit-article', 'submit article', 'editorial-guidelines',
  'submission-guidelines', 'submissions', 'become-a-contributor', 'pitch-us'
];

const TIER_2_KEYWORDS = [
  'blog', 'articles', 'insights', 'journal', 'editorial', 'news', 'contact', 'about'
];

/**
 * Score an internal link for publishing-opportunity relevance.
 * Tier 1 signals get 100+ points; Tier 2 signals get 20+ points.
 */
function scoreInternalLink(href, text, baseHost) {
  let parsed;
  try {
    parsed = new URL(href);
  } catch {
    return -1;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return -1;

  const normalizeHost = (h) => h.toLowerCase().replace(/^www\./, '');
  if (normalizeHost(parsed.hostname) !== normalizeHost(baseHost)) return -1;

  const pathAndQuery = `${parsed.pathname}${parsed.search}`.toLowerCase();
  if (pathAndQuery === '/' || pathAndQuery === '') return -1;
  if (EXCLUDED_EXTENSIONS.test(parsed.pathname)) return -1;
  if (NOISE_PATH_SEGMENTS.test(parsed.pathname)) return -1;

  const haystack = `${pathAndQuery} ${(text || '').toLowerCase()}`;
  let score = 0;

  for (const kw of TIER_1_KEYWORDS) {
    if (haystack.includes(kw)) score += 100;
  }
  for (const kw of TIER_2_KEYWORDS) {
    if (haystack.includes(kw)) score += 20;
  }

  // Prefer shorter, cleaner paths when scores tie
  if (score > 0) {
    score -= Math.min(15, parsed.pathname.split('/').filter(Boolean).length * 2);
  }

  return score;
}

/**
 * Extract structured DOM content from the current Playwright page.
 */
async function extractPageData(page, initialUrl, httpStatus) {
  let data = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
      data = await page.evaluate((maxChars) => {
    const getMeta = (nameOrProp) => {
      const el = document.querySelector(`meta[name="${nameOrProp}"], meta[property="${nameOrProp}"]`);
      return el ? (el.getAttribute('content') || '').trim() : '';
    };

    const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || '').trim().replace(/\s+/g, ' '),
      }))
      .filter((h) => h.text.length > 0)
      .slice(0, 60);

    const links = Array.from(document.querySelectorAll('a[href]'))
      .map((a) => ({
        text: (a.innerText || a.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' '),
        href: a.href,
      }))
      .filter((l) => l.href && !l.href.startsWith('javascript:'))
      .slice(0, 300);

    const mailtoEmails = links
      .filter((l) => l.href.toLowerCase().startsWith('mailto:'))
      .map((l) => l.href.replace(/^mailto:/i, '').split('?')[0].trim());

    const visibleText = (document.body?.innerText || '').slice(0, maxChars);
    const textEmails = visibleText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
    const emails = Array.from(new Set([...mailtoEmails, ...textEmails]))
      .map((e) => e.toLowerCase())
      .filter((e) => !/\.(png|jpe?g|gif|svg|webp)$/i.test(e));

    return {
      title: (document.title || '').trim(),
      meta: {
        description: getMeta('description'),
        ogTitle: getMeta('og:title'),
        ogDescription: getMeta('og:description'),
        keywords: getMeta('keywords'),
      },
      headings,
      links,
      emails,
      visibleText,
    };
      }, MAX_RAW_TEXT_CHARS);
      break;
    } catch (err) {
      if (attempt === 0 && (err?.message || '').includes('Execution context was destroyed')) {
        await page.waitForTimeout(1000);
        continue;
      }
      throw err;
    }
  }

  const finalUrl = page.url();

  return {
    sourceUrl: finalUrl,
    initialUrl,
    finalUrl,
    redirected: initialUrl.replace(/\/$/, '') !== finalUrl.replace(/\/$/, ''),
    httpStatus,
    accessible: httpStatus !== null && httpStatus < 400,
    ...data,
  };
}

/**
 * Scrape a single site (plus up to 2 high-signal internal links if root domain).
 */
async function scrapeSingleSite(browser, site) {
  const startedAt = Date.now();
  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    locale: 'en-US',
    viewport: { width: 1366, height: 768 },
    extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
    ignoreHTTPSErrors: true,
  });

  try {
    const page = await context.newPage();

    // Block heavy non-text assets to improve speed and reliability
    await page.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (type === 'image' || type === 'media' || type === 'font') {
        return route.abort();
      }
      return route.continue();
    });

    let response = null;
    let navError = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await page.goto(site.url, {
          waitUntil: 'domcontentloaded',
          timeout: PRIMARY_TIMEOUT_MS,
        });
        await page.waitForTimeout(800);
        navError = null;
        break;
      } catch (err) {
        navError = {
          code: err.name || 'NAVIGATION_ERROR',
          message: err.message || String(err),
        };
        if (Date.now() - startedAt > SITE_DEADLINE_MS - 5000) break;
      }
    }

    if (navError && !response) {
      const rawUrl = page.url();
      const safeFinalUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : site.url;
      return {
        ...site,
        finalUrl: safeFinalUrl,
        redirected: false,
        httpStatus: null,
        accessible: false,
        error: navError,
        primaryPage: null,
        discoveredPages: [],
      };
    }

    let httpStatus = response ? response.status() : null;

    // If a WAF returned 403 while blocking assets, retry once without asset interception
    if (httpStatus === 403 && Date.now() - startedAt < SITE_DEADLINE_MS - 10000) {
      try {
        await page.unroute('**/*');
        const retryResp = await page.goto(site.url, {
          waitUntil: 'domcontentloaded',
          timeout: PRIMARY_TIMEOUT_MS,
        });
        await page.waitForTimeout(800);
        if (retryResp) {
          httpStatus = retryResp.status();
        }
      } catch {
        // Keep original 403 status if retry fails
      }
    }

    const primaryPage = await extractPageData(page, site.url, httpStatus);
    const discoveredPages = [];

    // Automatically follow 1-2 high-signal internal links when evaluating a root domain
    if (site.isRootDomain && primaryPage.accessible && Date.now() - startedAt < SITE_DEADLINE_MS - 10000) {
      const finalHost = new URL(primaryPage.finalUrl).hostname;
      const scored = new Map();

      for (const link of primaryPage.links) {
        const s = scoreInternalLink(link.href, link.text, finalHost);
        if (s > 0) {
          const cleanHref = link.href.split('#')[0];
          if (cleanHref.replace(/\/$/, '') !== primaryPage.finalUrl.replace(/\/$/, '')) {
            const prev = scored.get(cleanHref) ?? 0;
            if (s > prev) scored.set(cleanHref, s);
          }
        }
      }

      const targets = Array.from(scored.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, MAX_INTERNAL_LINKS)
        .map(([href]) => href);

      for (const targetUrl of targets) {
        if (Date.now() - startedAt > SITE_DEADLINE_MS - 3000) break;
        try {
          const subResp = await page.goto(targetUrl, {
            waitUntil: 'domcontentloaded',
            timeout: INTERNAL_TIMEOUT_MS,
          });
          await page.waitForTimeout(500);
          const subStatus = subResp ? subResp.status() : null;
          if (subStatus !== null && subStatus < 400) {
            const subData = await extractPageData(page, targetUrl, subStatus);
            discoveredPages.push(subData);
          }
        } catch {
          // Ignore individual internal link failures; primary page data is already captured
        }
      }
    }

    return {
      ...site,
      finalUrl: primaryPage.finalUrl,
      redirected: primaryPage.redirected,
      httpStatus: primaryPage.httpStatus,
      accessible: primaryPage.accessible,
      error: null,
      primaryPage,
      discoveredPages,
    };
  } finally {
    await context.close().catch(() => {});
  }
}

/**
 * Resolve a Browserless WebSocket endpoint from either a full ws(s):// URL or a bare API token.
 */
function resolveBrowserlessEndpoints(wsEndpointOrToken) {
  const trimmed = (wsEndpointOrToken || '').trim();
  if (/^wss?:\/\//i.test(trimmed)) {
    return [trimmed];
  }
  const token = encodeURIComponent(trimmed);
  return [
    `wss://production-sfo.browserless.io/chromium/playwright?token=${token}`,
    `wss://chrome.browserless.io?token=${token}`,
  ];
}

/**
 * Scrape a batch of up to 5 websites concurrently via Browserless chromium.connect().
 */
export async function scrapeBatch(batch, wsEndpoint) {
  if (!wsEndpoint) {
    throw new Error('BROWSERLESS_WS_ENDPOINT is not configured.');
  }

  let browser = null;
  const onSignal = async () => {
    if (browser) {
      await browser.close().catch(() => {});
    }
    process.exit(143);
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);

  try {
    const endpoints = resolveBrowserlessEndpoints(wsEndpoint);
    let lastConnectErr = null;
    for (const ep of endpoints) {
      try {
        browser = await chromium.connect(ep, { timeout: 20000 });
        lastConnectErr = null;
        break;
      } catch (err) {
        // Fallback to CDP if endpoint is a standard Browserless CDP WebSocket URL
        try {
          browser = await chromium.connectOverCDP(ep, { timeout: 20000 });
          lastConnectErr = null;
          break;
        } catch (cdpErr) {
          lastConnectErr = cdpErr || err;
        }
      }
    }
    if (!browser) {
      throw lastConnectErr || new Error('Failed to connect to Browserless.');
    }
    const settled = await Promise.allSettled(
      batch.map((site) => scrapeSingleSite(browser, site))
    );

    return settled.map((res, idx) => {
      if (res.status === 'fulfilled') {
        return res.value;
      }
      return {
        ...batch[idx],
        finalUrl: batch[idx].url,
        redirected: false,
        httpStatus: null,
        accessible: false,
        error: {
          code: 'SCRAPER_EXCEPTION',
          message: res.reason?.message || String(res.reason),
        },
        primaryPage: null,
        discoveredPages: [],
      };
    });
  } finally {
    process.removeListener('SIGTERM', onSignal);
    process.removeListener('SIGINT', onSignal);
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}
