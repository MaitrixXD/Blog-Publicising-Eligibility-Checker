import 'dotenv/config';
import { scrapeBatch } from './scraper.js';
import { preprocessBatch } from './preprocessor.js';
import { parseBatchWithGemini } from './parser.js';
import { evaluateBatch } from './eligibility.js';
import { buildResultsPayload } from './results.js';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const raw = await readStdin();
  const batch = JSON.parse(raw || '[]');
  if (!Array.isArray(batch) || batch.length === 0) {
    process.stdout.write(JSON.stringify({ summary: { total: 0, yes: 0, no: 0, uncertain: 0 }, items: [] }));
    return;
  }

  const wsEndpoint = process.env.BROWSERLESS_API_KEY || process.env.BROWSERLESS_WS_ENDPOINT;
  const scraped = await scrapeBatch(batch, wsEndpoint);
  const preprocessed = preprocessBatch(scraped);
  const aiResults = await parseBatchWithGemini(preprocessed);
  const evaluated = evaluateBatch(preprocessed, aiResults);
  const payload = buildResultsPayload(evaluated);

  process.stdout.write(JSON.stringify(payload));
}

main().catch((err) => {
  process.stderr.write((err?.stack || err?.message || String(err)) + '\n');
  process.exit(1);
});
