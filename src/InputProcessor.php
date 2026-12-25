<?php

declare(strict_types=1);

namespace App;

/**
 * Extracts, validates, normalizes, exact-URL deduplicates, domain-groups,
 * and batches website URLs into groups of 5.
 */
final class InputProcessor
{
    private const URL_COLUMN_CANDIDATES = ['url', 'website', 'domain', 'site', 'link', 'homepage'];

    /**
     * Parse raw URLs from a CSV file.
     *
     * @return array{records: array<int, array<string, mixed>>, batches: array<int, array<int, array<string, mixed>>>, domainGroups: array<string, int>, invalidInputs: array<int, array{raw: string, reason: string}>}
     */
    public function processCsvFile(string $filePath, int $batchSize = 5): array
    {
        if (!is_file($filePath) || !is_readable($filePath)) {
            throw new \InvalidArgumentException('Uploaded CSV file could not be read.');
        }

        $handle = fopen($filePath, 'rb');
        if ($handle === false) {
            throw new \RuntimeException('Failed to open CSV file.');
        }

        $rawInputs = [];
        $columnIndex = 0;
        $isFirstRow = true;

        try {
            while (($row = fgetcsv($handle, 0, ',', '"', '\\')) !== false) {
                if ($row === [null] || count($row) === 0) {
                    continue;
                }

                if ($isFirstRow) {
                    $isFirstRow = false;
                    // Strip UTF-8 BOM from first cell if present
                    $row[0] = preg_replace('/^\xEF\xBB\xBF/', '', (string) $row[0]) ?? (string) $row[0];
                    $detected = $this->detectUrlColumn($row);
                    if ($detected !== null) {
                        $columnIndex = $detected;
                        continue; // Skip header row
                    }
                }

                $cell = trim((string) ($row[$columnIndex] ?? ''));
                if ($cell !== '') {
                    $rawInputs[] = $cell;
                }
            }
        } finally {
            fclose($handle);
        }

        return $this->processRawList($rawInputs, $batchSize);
    }

    /**
     * Parse raw URLs from pasted text (newline, comma, semicolon, or whitespace separated).
     *
     * @return array{records: array<int, array<string, mixed>>, batches: array<int, array<int, array<string, mixed>>>, domainGroups: array<string, int>, invalidInputs: array<int, array{raw: string, reason: string}>}
     */
    public function processText(string $text, int $batchSize = 5): array
    {
        $tokens = preg_split('/[\r\n,;\s]+/', trim($text)) ?: [];
        $rawInputs = array_values(array_filter(array_map('trim', $tokens), static fn(string $v): bool => $v !== ''));
        return $this->processRawList($rawInputs, $batchSize);
    }

    /**
     * @param array<int, string> $rawInputs
     * @return array{records: array<int, array<string, mixed>>, batches: array<int, array<int, array<string, mixed>>>, domainGroups: array<string, int>, invalidInputs: array<int, array{raw: string, reason: string}>}
     */
    public function processRawList(array $rawInputs, int $batchSize = 5): array
    {
        $records = [];
        $invalidInputs = [];
        $seenExactUrls = [];
        $domainCounts = [];
        $index = 0;

        foreach ($rawInputs as $raw) {
            $normalized = $this->normalizeAndValidateUrl($raw);
            if ($normalized === null) {
                $invalidInputs[] = [
                    'raw' => $raw,
                    'reason' => 'INVALID_URL_FORMAT',
                ];
                continue;
            }

            $exactKey = $normalized['exactKey'];
            if (isset($seenExactUrls[$exactKey])) {
                continue; // Exact URL deduplication
            }
            $seenExactUrls[$exactKey] = true;

            $domain = $normalized['domain'];
            $domainCounts[$domain] = ($domainCounts[$domain] ?? 0) + 1;

            $id = sprintf('site_%03d', $index + 1);
            $records[] = [
                'id' => $id,
                'originalIndex' => $index,
                'rawInput' => $raw,
                'url' => $normalized['url'],
                'domain' => $domain,
                'domainGroup' => $domain,
                'isRootDomain' => $normalized['isRootDomain'],
            ];
            $index++;
        }

        // Annotate each record with how many URLs share its domain
        foreach ($records as &$record) {
            $record['domainGroupSize'] = $domainCounts[$record['domain']] ?? 1;
        }
        unset($record);

        $batches = array_chunk($records, max(1, $batchSize));

        return [
            'records' => $records,
            'batches' => $batches,
            'domainGroups' => $domainCounts,
            'invalidInputs' => $invalidInputs,
        ];
    }

    /**
     * @param array<int, string|null> $headerRow
     */
    private function detectUrlColumn(array $headerRow): ?int
    {
        foreach ($headerRow as $idx => $cell) {
            $normalized = strtolower(trim((string) $cell));
            if (in_array($normalized, self::URL_COLUMN_CANDIDATES, true)) {
                return (int) $idx;
            }
        }
        return null;
    }

    /**
     * @return array{url: string, exactKey: string, domain: string, isRootDomain: bool}|null
     */
    private function normalizeAndValidateUrl(string $raw): ?array
    {
        $candidate = trim($raw);
        if ($candidate === '' || strlen($candidate) > 2048) {
            return null;
        }

        // Reject obvious non-web schemes like mailto:, javascript:, ftp:
        if (preg_match('/^[a-zA-Z][a-zA-Z0-9+.-]*:/', $candidate) && !preg_match('/^https?:\/\//i', $candidate)) {
            return null;
        }

        if (!preg_match('/^https?:\/\//i', $candidate)) {
            $candidate = 'https://' . ltrim($candidate, '/');
        }

        $parts = parse_url($candidate);
        if ($parts === false || empty($parts['host'])) {
            return null;
        }

        $scheme = strtolower($parts['scheme'] ?? 'https');
        if ($scheme !== 'http' && $scheme !== 'https') {
            return null;
        }

        $host = strtolower($parts['host']);
        // Must contain at least one dot and valid hostname characters
        if (!str_contains($host, '.') || !preg_match('/^[a-z0-9.-]+$/', $host)) {
            return null;
        }

        $port = isset($parts['port']) ? (int) $parts['port'] : null;
        $portSuffix = '';
        if ($port !== null && !(($scheme === 'http' && $port === 80) || ($scheme === 'https' && $port === 443))) {
            $portSuffix = ':' . $port;
        }

        $path = $parts['path'] ?? '/';
        if ($path === '') {
            $path = '/';
        } elseif ($path !== '/' && str_ends_with($path, '/')) {
            $path = rtrim($path, '/');
        }

        $query = isset($parts['query']) && $parts['query'] !== '' ? '?' . $parts['query'] : '';
        $normalizedUrl = "{$scheme}://{$host}{$portSuffix}{$path}{$query}";

        if (filter_var($normalizedUrl, FILTER_VALIDATE_URL) === false) {
            return null;
        }

        $domain = preg_replace('/^www\./i', '', $host) ?? $host;
        $exactKey = strtolower("{$scheme}://{$domain}{$portSuffix}{$path}{$query}");
        $isRootDomain = ($path === '/' && $query === '');

        return [
            'url' => $normalizedUrl,
            'exactKey' => $exactKey,
            'domain' => $domain,
            'isRootDomain' => $isRootDomain,
        ];
    }
}
