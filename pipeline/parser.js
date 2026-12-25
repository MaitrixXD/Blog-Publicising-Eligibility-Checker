import { GoogleGenAI, Type } from '@google/genai';

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    websiteDescription: { type: Type.STRING },
    websiteCategory: { type: Type.STRING },
    eligibilityPrediction: {
      type: Type.STRING,
      enum: ['YES', 'NO', 'UNCERTAIN'],
    },
    publishingMethod: {
      type: Type.STRING,
      enum: ['DIRECT', 'GUEST POST', 'EMAIL OUTREACH', 'NONE', 'UNKNOWN'],
    },
    evidence: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          sourceType: {
            type: Type.STRING,
            enum: ['link', 'heading', 'text', 'email', 'meta'],
          },
          sourceUrl: { type: Type.STRING },
          excerpt: { type: Type.STRING },
        },
        required: ['sourceType', 'sourceUrl', 'excerpt'],
      },
    },
    editorialEmail: { type: Type.STRING, nullable: true },
    reasoning: { type: Type.STRING },
    confidenceScore: { type: Type.INTEGER },
  },
  required: [
    'websiteDescription',
    'websiteCategory',
    'eligibilityPrediction',
    'publishingMethod',
    'evidence',
    'editorialEmail',
    'reasoning',
    'confidenceScore',
  ],
};

function buildPrompt(preprocessed) {
  return `You are an editorial research analyst evaluating whether a website accepts external blog contributions or guest posts.

Analyze the following preprocessed website data (including any discovered internal pages) and answer:
1. What does the website do?
2. What industry or niche does it belong to?
3. Is it a blog, publication, business, SaaS platform, agency, portfolio, etc.?
4. Does it publish articles, blogs, guest posts, or external contributions?
5. Is there evidence of an external publishing opportunity (e.g., "Write for us", "Guest post", "Contribute", submission guidelines, contributor bio)?
6. Is there a publicly available email for guest-post or editorial enquiries?
7. How likely is this website to accept a blog contribution?

Rules:
- Only cite evidence that actually appears in the provided website data.
- For each evidence item, set "sourceUrl" to the exact page URL from the data where it appeared, and "excerpt" to a short verbatim quote, link text/URL, or email.
- "confidenceScore" must be an integer from 0 to 100.
- If a site has a blog but no clear external submission policy or contact, be conservative (UNCERTAIN or NO).

Website Data:
${JSON.stringify({
  url: preprocessed.finalUrl,
  domain: preprocessed.domain,
  content: preprocessed.content,
})}`;
}

/**
 * Call Gemini for a single usable preprocessed website with exponential backoff retries.
 */
export async function parseSiteWithGemini(preprocessed, options = {}) {
  if (!preprocessed.usable || !preprocessed.content) {
    return {
      aiSkipped: true,
      aiOk: false,
      aiError: null,
      prediction: null,
    };
  }

  const apiKey = options.apiKey || process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      aiSkipped: false,
      aiOk: false,
      aiError: 'GEMINI_API_KEY is not configured.',
      prediction: null,
    };
  }

  const fallbackModels = [
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash',
    'gemini-3.1-flash-lite',
    'gemini-flash-latest',
  ];
  let model = options.model || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const triedModels = new Set();
  const ai = new GoogleGenAI({ apiKey });
  const prompt = buildPrompt(preprocessed);

  let lastError = 'Unknown Gemini error';
  for (let attempt = 0; attempt < 4; attempt++) {
    triedModels.add(model);
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA,
        },
      });

      const rawText = response.text || '';
      const parsed = JSON.parse(rawText);
      return {
        aiSkipped: false,
        aiOk: true,
        aiError: null,
        prediction: parsed,
      };
    } catch (err) {
      lastError = err?.message || String(err);
      const isTransientDemand = lastError.includes('503') || lastError.includes('429') || lastError.includes('UNAVAILABLE');
      const isNotFound = lastError.includes('NOT_FOUND');

      if (isNotFound || isTransientDemand) {
        const nextModel = fallbackModels.find((m) => !triedModels.has(m));
        if (nextModel) {
          model = nextModel;
        }
      }

      if (attempt < 3) {
        const jitter = Math.floor(Math.random() * 500);
        await new Promise((r) => setTimeout(r, 1200 * Math.pow(2, attempt) + jitter));
      }
    }
  }

  return {
    aiSkipped: false,
    aiOk: false,
    aiError: lastError,
    prediction: null,
  };
}

export async function parseBatchWithGemini(preprocessedBatch, options = {}) {
  // Process with concurrency of 2 to avoid sudden 503 demand spikes on Gemini
  const results = new Array(preprocessedBatch.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < preprocessedBatch.length) {
      const idx = cursor++;
      results[idx] = await parseSiteWithGemini(preprocessedBatch[idx], options);
    }
  };
  await Promise.all([worker(), worker()]);
  return results;
}
