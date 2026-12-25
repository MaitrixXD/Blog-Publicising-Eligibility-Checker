<?php

declare(strict_types=1);

/**
 * PHP Front Controller for API routes, read-only SSE streaming, CSV export, and React SPA.
 */

$rootDir = dirname(__DIR__);
require_once $rootDir . '/src/Config.php';
require_once $rootDir . '/src/InputProcessor.php';
require_once $rootDir . '/src/JobStore.php';
require_once $rootDir . '/src/BatchManager.php';

use App\BatchManager;
use App\Config;
use App\InputProcessor;
use App\JobStore;

Config::load($rootDir);

$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

// Serve static files from public/ when not an /api/ route
if (!str_starts_with($uriPath, '/api/')) {
    $candidate = realpath(__DIR__ . $uriPath);
    if ($uriPath !== '/' && $candidate !== false && str_starts_with($candidate, __DIR__) && is_file($candidate)) {
        return false; // Let PHP built-in server serve the static asset
    }

    $indexFile = __DIR__ . '/index.html';
    if (is_file($indexFile)) {
        header('Content-Type: text/html; charset=utf-8');
        readfile($indexFile);
        return true;
    }

    http_response_code(503);
    header('Content-Type: application/json');
    echo json_encode(['error' => 'Frontend not built yet. Run: cd frontend && npm run build']);
    return true;
}

// Never leak PHP warnings/deprecations into JSON, SSE, or CSV responses
@ini_set('display_errors', '0');

$jobStore = new JobStore(Config::storageDir($rootDir));
$batchManager = new BatchManager($rootDir, $jobStore);
$inputProcessor = new InputProcessor();

// POST /api/analyze
if ($method === 'POST' && $uriPath === '/api/analyze') {
    try {
        $batchSize = Config::batchSize();
        if (!empty($_FILES['file']['tmp_name'])) {
            $processed = $inputProcessor->processCsvFile($_FILES['file']['tmp_name'], $batchSize);
        } else {
            $rawBody = file_get_contents('php://input') ?: '';
            $json = json_decode($rawBody, true);
            $urlsText = is_array($json) ? (string) ($json['urlsText'] ?? '') : (string) ($_POST['urlsText'] ?? '');
            $processed = $inputProcessor->processText($urlsText, $batchSize);
        }

        if (count($processed['records']) === 0) {
            jsonResponse(400, [
                'error' => 'No valid HTTP/HTTPS URLs found in input.',
                'invalidInputs' => $processed['invalidInputs'],
            ]);
            return true;
        }

        $job = $batchManager->createAndStartJob($processed);
        jsonResponse(201, [
            'jobId' => $job['jobId'],
            'status' => $job['status'],
            'totalCount' => $job['totalCount'],
            'batchesCount' => $job['batchesCount'],
            'domainGroups' => $job['domainGroups'],
            'invalidInputs' => $job['invalidInputs'],
        ]);
    } catch (\RuntimeException $e) {
        $code = $e->getCode() === 429 ? 429 : 500;
        jsonResponse($code, ['error' => $e->getMessage()]);
    } catch (\Throwable $e) {
        jsonResponse(400, ['error' => $e->getMessage()]);
    }
    return true;
}

// Match /api/jobs/{jobId}[/action]
if (preg_match('#^/api/jobs/([a-zA-Z0-9_-]+)(?:/([a-z]+))?$#', $uriPath, $matches)) {
    $jobId = $matches[1];
    $action = $matches[2] ?? '';

    // GET /api/jobs/{jobId}
    if ($method === 'GET' && $action === '') {
        $job = $jobStore->load($jobId);
        if ($job === null) {
            jsonResponse(404, ['error' => 'Job not found']);
            return true;
        }
        unset($job['batches']); // Keep response compact
        jsonResponse(200, $job);
        return true;
    }

    // POST /api/jobs/{jobId}/cancel
    if ($method === 'POST' && $action === 'cancel') {
        $job = $batchManager->cancelJob($jobId);
        if ($job === null) {
            jsonResponse(404, ['error' => 'Job not found']);
            return true;
        }
        jsonResponse(200, [
            'jobId' => $job['jobId'],
            'status' => $job['status'],
            'completedCount' => $job['completedCount'] ?? 0,
            'totalCount' => $job['totalCount'] ?? 0,
        ]);
        return true;
    }

    // POST /api/jobs/{jobId}/resume
    if ($method === 'POST' && $action === 'resume') {
        try {
            $job = $batchManager->resumeJob($jobId);
            if ($job === null) {
                jsonResponse(404, ['error' => 'Job not found']);
                return true;
            }
            jsonResponse(200, [
                'jobId' => $job['jobId'],
                'status' => $job['status'],
                'currentBatchIndex' => $job['currentBatchIndex'] ?? 0,
                'batchesCount' => $job['batchesCount'] ?? 0,
            ]);
        } catch (\RuntimeException $e) {
            $code = $e->getCode() === 429 ? 429 : 500;
            jsonResponse($code, ['error' => $e->getMessage()]);
        }
        return true;
    }

    // GET /api/jobs/{jobId}/export?filter=YES|NO|UNCERTAIN
    if ($method === 'GET' && $action === 'export') {
        $job = $jobStore->load($jobId);
        if ($job === null) {
            jsonResponse(404, ['error' => 'Job not found']);
            return true;
        }

        $filter = strtoupper(trim((string) ($_GET['filter'] ?? 'ALL')));
        $items = $job['results'] ?? [];
        if (in_array($filter, ['YES', 'NO', 'UNCERTAIN'], true)) {
            $items = array_values(array_filter(
                $items,
                static fn(array $item): bool => ($item['finalEligibility'] ?? '') === $filter
            ));
        }

        $filename = "eligibility-results-{$jobId}" . ($filter !== 'ALL' ? '-' . strtolower($filter) : '') . '.csv';
        header('Content-Type: text/csv; charset=utf-8');
        header('Content-Disposition: attachment; filename="' . $filename . '"');

        $out = fopen('php://output', 'wb');
        if ($out !== false) {
            // UTF-8 BOM for clean Excel/Numbers rendering
            fwrite($out, "\xEF\xBB\xBF");
            fputcsv($out, [
                'Website Link',
                'Blog Upload Option',
                'Reason',
            ], ',', '"', '');

            foreach ($items as $item) {
                $rawFinal = (string) ($item['finalUrl'] ?? '');
                $websiteLink = preg_match('/^https?:\/\//i', $rawFinal) ? $rawFinal : (string) ($item['url'] ?? '');

                $eligibility = strtoupper((string) ($item['finalEligibility'] ?? 'UNCERTAIN'));
                $blogUploadOption = match ($eligibility) {
                    'YES' => 'Yes',
                    'NO' => 'No',
                    default => 'Uncertain',
                };

                $reason = trim((string) ($item['aiPrediction']['reasoning'] ?? ''));
                if ($reason === '') {
                    $notes = $item['verificationNotes'] ?? [];
                    $techReason = (string) ($item['technicalFailureReason'] ?? '');
                    $rejReasons = $item['rejectionReasons'] ?? [];
                    $reason = (string) ($notes[0] ?? ($techReason !== '' ? $techReason : implode(', ', $rejReasons)));
                }
                $reason = trim((string) preg_replace('/\s+/', ' ', $reason));

                fputcsv($out, [
                    csvSafe($websiteLink),
                    csvSafe($blogUploadOption),
                    csvSafe($reason),
                ], ',', '"', '');
            }
            fclose($out);
        }
        return true;
    }

    // GET /api/jobs/{jobId}/stream (Read-only SSE tailer)
    if ($method === 'GET' && $action === 'stream') {
        $job = $jobStore->load($jobId);
        if ($job === null) {
            jsonResponse(404, ['error' => 'Job not found']);
            return true;
        }

        @ini_set('output_buffering', 'off');
        @ini_set('zlib.output_compression', '0');
        while (ob_get_level() > 0) {
            ob_end_flush();
        }

        header('Content-Type: text/event-stream');
        header('Cache-Control: no-cache');
        header('Connection: keep-alive');
        header('X-Accel-Buffering: no');

        $lastBatchSent = -1;
        $lastStatus = '';

        // Emit initial snapshot so reconnecting clients immediately get existing progress
        sendSseEvent('snapshot', [
            'jobId' => $job['jobId'],
            'status' => $job['status'],
            'currentBatchIndex' => $job['currentBatchIndex'] ?? 0,
            'batchesCount' => $job['batchesCount'] ?? 0,
            'completedCount' => $job['completedCount'] ?? 0,
            'totalCount' => $job['totalCount'] ?? 0,
            'summary' => $job['summary'] ?? [],
            'items' => $job['results'] ?? [],
        ]);
        $lastBatchSent = (int) ($job['currentBatchIndex'] ?? 0);
        $lastStatus = (string) ($job['status'] ?? '');

        if (in_array($lastStatus, ['completed', 'cancelled', 'failed'], true)) {
            sendSseEvent('job_' . $lastStatus, [
                'jobId' => $job['jobId'],
                'status' => $lastStatus,
                'summary' => $job['summary'] ?? [],
                'items' => $job['results'] ?? [],
                'error' => $job['error'] ?? null,
            ]);
            return true;
        }

        $startedAt = time();
        while (!connection_aborted()) {
            $current = $jobStore->load($jobId);
            if ($current === null) {
                break;
            }

            $currentBatch = (int) ($current['currentBatchIndex'] ?? 0);
            $status = (string) ($current['status'] ?? '');

            if ($currentBatch > $lastBatchSent) {
                sendSseEvent('batch_completed', [
                    'jobId' => $current['jobId'],
                    'status' => $status,
                    'currentBatchIndex' => $currentBatch,
                    'batchesCount' => $current['batchesCount'] ?? 0,
                    'completedCount' => $current['completedCount'] ?? 0,
                    'totalCount' => $current['totalCount'] ?? 0,
                    'summary' => $current['summary'] ?? [],
                    'items' => $current['results'] ?? [],
                ]);
                $lastBatchSent = $currentBatch;
            }

            if (in_array($status, ['completed', 'cancelled', 'failed'], true)) {
                sendSseEvent('job_' . $status, [
                    'jobId' => $current['jobId'],
                    'status' => $status,
                    'summary' => $current['summary'] ?? [],
                    'items' => $current['results'] ?? [],
                    'error' => $current['error'] ?? null,
                ]);
                break;
            }

            // Heartbeat every ~10s or safety cap after 30 minutes
            if ((time() - $startedAt) > 1800) {
                break;
            }

            echo ": heartbeat\n\n";
            flush();
            usleep(400000); // 400ms
        }
        return true;
    }
}

jsonResponse(404, ['error' => 'Not found']);
return true;

/**
 * @param array<string, mixed> $data
 */
function jsonResponse(int $status, array $data): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_SLASHES);
}

/**
 * @param array<string, mixed> $payload
 */
function sendSseEvent(string $event, array $payload): void
{
    echo "event: {$event}\n";
    echo 'data: ' . json_encode($payload, JSON_UNESCAPED_SLASHES) . "\n\n";
    flush();
}

/**
 * Neutralize CSV formula injection (=, +, -, @, tab, CR).
 */
function csvSafe(string $value): string
{
    if ($value !== '' && preg_match('/^[=+\-@\t\r]/', $value)) {
        return "'" . $value;
    }
    return $value;
}
