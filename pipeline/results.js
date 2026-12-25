import { stringify } from 'csv-stringify/sync';

function csvSafe(value) {
  const str = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * Merge and sort evaluated items strictly by originalIndex ascending.
 */
export function buildResultsPayload(items) {
  const sorted = [...items].sort((a, b) => (a.originalIndex ?? 0) - (b.originalIndex ?? 0));

  const summary = {
    total: sorted.length,
    yes: 0,
    no: 0,
    uncertain: 0,
  };

  for (const item of sorted) {
    if (item.finalEligibility === 'YES') summary.yes++;
    else if (item.finalEligibility === 'NO') summary.no++;
    else summary.uncertain++;
  }

  return { summary, items: sorted };
}

/**
 * Generate UTF-8 BOM + formula-injection-safe CSV string.
 */
export function resultsToCsv(items, filter = 'ALL') {
  const sorted = [...items].sort((a, b) => (a.originalIndex ?? 0) - (b.originalIndex ?? 0));
  const filtered =
    filter === 'YES' || filter === 'NO' || filter === 'UNCERTAIN'
      ? sorted.filter((i) => i.finalEligibility === filter)
      : sorted;

  const rows = filtered.map((item) => {
    const websiteLink = /^https?:\/\//i.test(item.finalUrl || '') ? item.finalUrl : item.url;
    const elig = String(item.finalEligibility || 'UNCERTAIN').toUpperCase();
    const blogUploadOption = elig === 'YES' ? 'Yes' : elig === 'NO' ? 'No' : 'Uncertain';

    let reason = (item.aiPrediction?.reasoning || '').trim();
    if (!reason) {
      reason =
        item.verificationNotes?.[0] ||
        item.technicalFailureReason ||
        (item.rejectionReasons || []).join(', ') ||
        '';
    }

    return [
      csvSafe(websiteLink),
      csvSafe(blogUploadOption),
      csvSafe(reason),
    ];
  });

  const csvBody = stringify(rows, {
    header: true,
    columns: [
      'Website Link',
      'Blog Upload Option',
      'Reason',
    ],
  });

  return '\uFEFF' + csvBody;
}
