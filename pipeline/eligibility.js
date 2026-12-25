import { z } from 'zod';

const EvidenceSchema = z.object({
  sourceType: z.enum(['link', 'heading', 'text', 'email', 'meta']),
  sourceUrl: z.string().min(1),
  excerpt: z.string().min(1),
});

export const GeminiPredictionSchema = z.object({
  websiteDescription: z.string().min(1),
  websiteCategory: z.string().min(1),
  eligibilityPrediction: z.enum(['YES', 'NO', 'UNCERTAIN']),
  publishingMethod: z.enum(['DIRECT', 'GUEST POST', 'EMAIL OUTREACH', 'NONE', 'UNKNOWN']),
  evidence: z.array(EvidenceSchema),
  editorialEmail: z.string().nullable(),
  reasoning: z.string().min(1),
  confidenceScore: z.number().int().min(0).max(100),
});

const NEGATIVE_POLICY_PATTERNS = [
  /we do not accept guest posts/i,
  /not accepting guest posts/i,
  /do not accept unsolicited/i,
  /no guest posts/i,
  /not accepting contributions/i,
  /we don't accept guest/i,
];

const PLACEHOLDER_EMAIL_PREFIXES = /^(noreply|no-reply|donotreply|mailer-daemon|postmaster)@/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function normalizeForMatch(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}@.\s:/-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidEditorialEmail(email) {
  if (!email || typeof email !== 'string') return false;
  const trimmed = email.trim().toLowerCase();
  if (!EMAIL_REGEX.test(trimmed)) return false;
  if (PLACEHOLDER_EMAIL_PREFIXES.test(trimmed)) return false;
  if (/\.(png|jpe?g|gif|svg|webp)$/i.test(trimmed)) return false;
  return true;
}

/**
 * Verify a single evidence item against the actual scraped/preprocessed sources.
 */
function verifyEvidenceItem(item, preprocessed) {
  const pages = preprocessed.content?.pages || [];
  const links = preprocessed.content?.highSignalLinks || [];
  const emails = preprocessed.content?.emails || [];

  const targetUrlNorm = item.sourceUrl.replace(/\/$/, '').toLowerCase();
  const matchingPages = pages.filter(
    (p) => (p.sourceUrl || '').replace(/\/$/, '').toLowerCase() === targetUrlNorm
  );
  const candidatePages = matchingPages.length > 0 ? matchingPages : pages;

  const excerptNorm = normalizeForMatch(item.excerpt);
  if (!excerptNorm) {
    return { ...item, verified: false };
  }

  if (item.sourceType === 'email') {
    const emailMatch = emails.some((e) => excerptNorm.includes(e.email.toLowerCase()));
    return { ...item, verified: emailMatch };
  }

  if (item.sourceType === 'link') {
    const linkMatch = links.some((l) => {
      const textNorm = normalizeForMatch(l.text);
      const hrefNorm = normalizeForMatch(l.href);
      return textNorm.includes(excerptNorm) || hrefNorm.includes(excerptNorm) || excerptNorm.includes(hrefNorm);
    });
    if (linkMatch) return { ...item, verified: true };
  }

  // Build normalized corpus from candidate pages (title, meta, headings, cleanedText)
  for (const pg of candidatePages) {
    const corpus = normalizeForMatch([
      pg.title,
      pg.meta?.description,
      pg.meta?.ogDescription,
      ...(pg.headings || []).map((h) => h.text),
      pg.cleanedText,
    ].join(' '));

    if (corpus.includes(excerptNorm)) {
      return { ...item, verified: true };
    }

    // Token overlap fallback (>= 75% of meaningful words present)
    const tokens = excerptNorm.split(' ').filter((t) => t.length >= 3);
    if (tokens.length >= 3) {
      const hits = tokens.filter((t) => corpus.includes(t)).length;
      if (hits / tokens.length >= 0.75) {
        return { ...item, verified: true };
      }
    }
  }

  return { ...item, verified: false };
}

/**
 * Deterministic JavaScript verification & eligibility engine.
 * Gemini recommends; JavaScript validates and produces the final result.
 */
export function evaluateEligibility(preprocessed, aiResult, thresholds = {}) {
  const yesThreshold = Number(thresholds.yesThreshold ?? process.env.CONFIDENCE_YES_THRESHOLD ?? 70);
  const noThreshold = Number(thresholds.noThreshold ?? process.env.CONFIDENCE_NO_THRESHOLD ?? 40);

  const baseRecord = {
    id: preprocessed.id,
    originalIndex: preprocessed.originalIndex,
    rawInput: preprocessed.rawInput,
    url: preprocessed.url,
    finalUrl: preprocessed.finalUrl,
    domain: preprocessed.domain,
    domainGroup: preprocessed.domainGroup,
    domainGroupSize: preprocessed.domainGroupSize || 1,
    httpStatus: preprocessed.httpStatus,
    redirected: Boolean(preprocessed.redirected),
    discoveredSourceUrls: preprocessed.discoveredSourceUrls || [],
    technicalStatus: preprocessed.technicalStatus,
    technicalFailureReason: preprocessed.technicalFailureReason,
  };

  // 1. Technical failure rules (strictly separated from editorial decisions)
  if (!preprocessed.usable) {
    const isPermanent = preprocessed.technicalStatus === 'FAILED_PERMANENT';
    return {
      ...baseRecord,
      finalEligibility: isPermanent ? 'NO' : 'UNCERTAIN',
      finalPublishingMethod: 'UNKNOWN',
      finalConfidence: 0,
      verifiedEvidence: [],
      verifiedEvidenceCount: 0,
      rejectionReasons: [preprocessed.technicalFailureReason || 'TECHNICAL_FAILURE'],
      verificationNotes: [
        isPermanent
          ? 'Permanent technical failure (HTTP 4xx/DNS); classified as NO.'
          : 'Transient technical failure (timeout/5xx/bot challenge); classified as UNCERTAIN for retry/review.',
      ],
      aiPrediction: null,
    };
  }

  // 2. Missing AI response or API failure
  if (!aiResult || !aiResult.aiOk || !aiResult.prediction) {
    return {
      ...baseRecord,
      finalEligibility: 'UNCERTAIN',
      finalPublishingMethod: 'UNKNOWN',
      finalConfidence: 0,
      verifiedEvidence: [],
      verifiedEvidenceCount: 0,
      rejectionReasons: ['AI_RESPONSE_INVALID_OR_MISSING'],
      verificationNotes: [
        `Gemini interpretation unavailable: ${aiResult?.aiError || 'missing response'}.`,
      ],
      aiPrediction: null,
    };
  }

  // 3. Schema validation via Zod
  const parsed = GeminiPredictionSchema.safeParse(aiResult.prediction);
  if (!parsed.success) {
    return {
      ...baseRecord,
      finalEligibility: 'UNCERTAIN',
      finalPublishingMethod: 'UNKNOWN',
      finalConfidence: 0,
      verifiedEvidence: [],
      verifiedEvidenceCount: 0,
      rejectionReasons: ['AI_SCHEMA_VALIDATION_FAILED'],
      verificationNotes: ['Gemini response failed strict schema validation.'],
      aiPrediction: aiResult.prediction,
    };
  }

  const ai = parsed.data;
  const verificationNotes = [];
  const rejectionReasons = [];

  // 4. Verify evidence against scraped sources
  const verifiedEvidence = ai.evidence.map((ev) => verifyEvidenceItem(ev, preprocessed));
  const verifiedCount = verifiedEvidence.filter((ev) => ev.verified).length;
  if (ai.evidence.length > 0 && verifiedCount < ai.evidence.length) {
    verificationNotes.push(
      `Verified ${verifiedCount} of ${ai.evidence.length} cited evidence items against scraped pages.`
    );
  }

  // Verify editorial email if provided or if EMAIL OUTREACH
  const scrapedEmails = (preprocessed.content?.emails || []).map((e) => e.email.toLowerCase());
  let verifiedEmail = null;
  if (isValidEditorialEmail(ai.editorialEmail)) {
    const candidate = ai.editorialEmail.trim().toLowerCase();
    if (scrapedEmails.includes(candidate)) {
      verifiedEmail = candidate;
    } else {
      verificationNotes.push(`AI-suggested email "${candidate}" was not found in scraped page emails.`);
    }
  }
  if (!verifiedEmail && ai.publishingMethod === 'EMAIL OUTREACH') {
    const fallback = scrapedEmails.find((e) => isValidEditorialEmail(e));
    if (fallback) verifiedEmail = fallback;
  }

  // 5. Check explicit negative publishing policy in scraped text
  const allText = (preprocessed.content?.pages || []).map((p) => p.cleanedText).join('\n');
  const hasNegativePolicy = NEGATIVE_POLICY_PATTERNS.some((re) => re.test(allText));

  let finalEligibility = ai.eligibilityPrediction;
  let finalMethod = ai.publishingMethod;
  const finalConfidence = ai.confidenceScore;

  if (hasNegativePolicy) {
    finalEligibility = 'NO';
    finalMethod = 'NONE';
    rejectionReasons.push('NEGATIVE_PUBLISHING_POLICY');
    verificationNotes.push('Explicit negative guest-post/submission policy detected in page text.');
  } else {
    // 6. Resolve contradictions & enforce evidence/threshold rules
    if (finalEligibility === 'YES') {
      if (verifiedCount === 0) {
        finalEligibility = 'UNCERTAIN';
        rejectionReasons.push('NO_VERIFIED_EVIDENCE_FOR_YES');
        verificationNotes.push('Downgraded YES to UNCERTAIN: zero evidence items verified against scraped sources.');
      } else if (finalMethod === 'NONE' || finalMethod === 'UNKNOWN') {
        finalEligibility = 'UNCERTAIN';
        rejectionReasons.push('CONTRADICTORY_METHOD_FOR_YES');
        verificationNotes.push(`Downgraded YES to UNCERTAIN: publishing method is ${finalMethod}.`);
      } else if (finalMethod === 'EMAIL OUTREACH' && !verifiedEmail) {
        finalEligibility = 'UNCERTAIN';
        rejectionReasons.push('MISSING_VERIFIED_EDITORIAL_EMAIL');
        verificationNotes.push('Downgraded YES to UNCERTAIN: EMAIL OUTREACH requires a verified editorial email.');
      } else if (finalConfidence < noThreshold) {
        finalEligibility = 'NO';
        rejectionReasons.push('CONFIDENCE_BELOW_NO_THRESHOLD');
        verificationNotes.push(`Confidence ${finalConfidence} < ${noThreshold}; classified as NO.`);
      } else if (finalConfidence < yesThreshold) {
        finalEligibility = 'UNCERTAIN';
        rejectionReasons.push('LOW_CONFIDENCE_FOR_YES');
        verificationNotes.push(`Confidence ${finalConfidence} below ${yesThreshold} threshold; classified as UNCERTAIN.`);
      }
    } else if (finalEligibility === 'NO') {
      if ((finalMethod === 'DIRECT' || finalMethod === 'GUEST POST') && verifiedCount > 0) {
        finalEligibility = 'UNCERTAIN';
        rejectionReasons.push('CONTRADICTORY_PREDICTION');
        verificationNotes.push('Gemini predicted NO despite verified publishing evidence; flagged as UNCERTAIN.');
      } else if (finalConfidence < noThreshold) {
        finalEligibility = 'UNCERTAIN';
        rejectionReasons.push('LOW_CONFIDENCE_FOR_NO');
        verificationNotes.push(`NO prediction had low confidence (${finalConfidence} < ${noThreshold}); classified as UNCERTAIN.`);
      } else {
        rejectionReasons.push('NO_PUBLISHING_OPPORTUNITY');
      }
    } else {
      // UNCERTAIN
      if (finalConfidence < noThreshold && verifiedCount === 0) {
        finalEligibility = 'NO';
        rejectionReasons.push('LOW_CONFIDENCE_AND_NO_EVIDENCE');
        verificationNotes.push(`Confidence ${finalConfidence} < ${noThreshold} with no verified evidence; classified as NO.`);
      } else {
        rejectionReasons.push('INSUFFICIENT_OR_AMBIGUOUS_SIGNALS');
      }
    }
  }

  return {
    ...baseRecord,
    finalEligibility,
    finalPublishingMethod: finalMethod,
    finalConfidence,
    verifiedEvidence,
    verifiedEvidenceCount: verifiedCount,
    rejectionReasons,
    verificationNotes,
    aiPrediction: {
      ...ai,
      editorialEmail: verifiedEmail ?? ai.editorialEmail,
    },
  };
}

export function evaluateBatch(preprocessedBatch, aiResults, thresholds = {}) {
  return preprocessedBatch.map((site, idx) =>
    evaluateEligibility(site, aiResults[idx], thresholds)
  );
}
