<?php

declare(strict_types=1);

/**
 * Detached background CLI worker for executing a job's batches of 5.
 * Usage: php src/runJob.php <jobId>
 */

require_once __DIR__ . '/Config.php';
require_once __DIR__ . '/JobStore.php';

use App\Config;
use App\JobStore;

$rootDir = dirname(__DIR__);
Config::load($rootDir);

$jobId = $argv[1] ?? '';
if ($jobId === '') {
    fwrite(STDERR, "Usage: php src/runJob.php <jobId>\n");
    exit(1);
}

$jobStore = new JobStore(Config::storageDir($rootDir));
$job = $jobStore->load($jobId);
if ($job === null) {
    fwrite(STDERR, "Job not found: {$jobId}\n");
    exit(1);
}

if (($job['cancelled'] ?? false) === true) {
    $job['status'] = 'cancelled';
    $jobStore->save($jobId, $job);
    exit(0);
}

$job['status'] = 'running';
$job['workerPid'] = getmypid();
$jobStore->save($jobId, $job);

$batches = $job['batches'] ?? [];
$totalBatches = count($batches);
$startBatch = (int) ($job['currentBatchIndex'] ?? 0);

for ($batchIndex = $startBatch; $batchIndex < $totalBatches; $batchIndex++) {
    // Re-check cancellation before starting each batch
    if ($jobStore->isCancelled($jobId)) {
        $job = $jobStore->load($jobId) ?? $job;
        $job['status'] = 'cancelled';
        $job['workerPid'] = null;
        $job['childPid'] = null;
        $jobStore->save($jobId, $job);
        exit(0);
    }

    $batch = $batches[$batchIndex];
    $batchResult = runBatchWithRetries($rootDir, $jobStore, $jobId, $batch, 2);

    if ($jobStore->isCancelled($jobId)) {
        $job = $jobStore->load($jobId) ?? $job;
        $job['status'] = 'cancelled';
        $job['workerPid'] = null;
        $job['childPid'] = null;
        $jobStore->save($jobId, $job);
        exit(0);
    }

    if (!$batchResult['ok']) {
        $job = $jobStore->load($jobId) ?? $job;
        $job['status'] = 'failed';
        $job['error'] = $batchResult['error'] ?? 'Batch execution failed.';
        $job['workerPid'] = null;
        $job['childPid'] = null;
        $jobStore->save($jobId, $job);
        exit(1);
    }

    // Merge batch results and preserve originalIndex order
    $job = $jobStore->load($jobId) ?? $job;
    $existingById = [];
    foreach (($job['results'] ?? []) as $item) {
        if (isset($item['id'])) {
            $existingById[$item['id']] = $item;
        }
    }
    foreach ($batchResult['items'] as $item) {
        if (isset($item['id'])) {
            $existingById[$item['id']] = $item;
        }
    }

    $merged = array_values($existingById);
    usort($merged, static fn(array $a, array $b): int => ($a['originalIndex'] ?? 0) <=> ($b['originalIndex'] ?? 0));

    $job['results'] = $merged;
    $job['completedCount'] = count($merged);
    $job['currentBatchIndex'] = $batchIndex + 1;
    $job['summary'] = computeSummary($merged, (int) ($job['totalCount'] ?? count($merged)));
    $job['childPid'] = null;
    $jobStore->save($jobId, $job);
}

$job = $jobStore->load($jobId) ?? $job;
if (($job['cancelled'] ?? false) === true) {
    $job['status'] = 'cancelled';
} else {
    $job['status'] = 'completed';
}
$job['workerPid'] = null;
$job['childPid'] = null;
$jobStore->save($jobId, $job);
exit(0);

/**
 * @param array<int, array<string, mixed>> $batch
 * @return array{ok: bool, items: array<int, array<string, mixed>>, error?: string}
 */
function runBatchWithRetries(string $rootDir, JobStore $jobStore, string $jobId, array $batch, int $maxRetries): array
{
    $attempt = 0;
    $lastError = 'Unknown batch error';

    while ($attempt <= $maxRetries) {
        if ($jobStore->isCancelled($jobId)) {
            return ['ok' => false, 'items' => [], 'error' => 'Cancelled'];
        }

        $res = executeNodeBatch($rootDir, $jobStore, $jobId, $batch);
        if ($res['ok']) {
            return $res;
        }

        $lastError = $res['error'] ?? $lastError;
        $attempt++;
        if ($attempt <= $maxRetries) {
            sleep((int) pow(2, $attempt - 1));
        }
    }

    return ['ok' => false, 'items' => [], 'error' => $lastError];
}

/**
 * @param array<int, array<string, mixed>> $batch
 * @return array{ok: bool, items: array<int, array<string, mixed>>, error?: string}
 */
function executeNodeBatch(string $rootDir, JobStore $jobStore, string $jobId, array $batch): array
{
    $runnerPath = $rootDir . '/pipeline/runBatch.js';
    $descriptors = [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ];

    $proc = proc_open(['node', $runnerPath], $descriptors, $pipes, $rootDir);
    if (!is_resource($proc)) {
        return ['ok' => false, 'items' => [], 'error' => 'Failed to start Node pipeline process.'];
    }

    $status = proc_get_status($proc);
    $childPid = (int) ($status['pid'] ?? 0);
    if ($childPid > 0) {
        $job = $jobStore->load($jobId);
        if ($job !== null) {
            $job['childPid'] = $childPid;
            $jobStore->save($jobId, $job);
        }
    }

    $payload = json_encode($batch, JSON_UNESCAPED_SLASHES);
    fwrite($pipes[0], $payload === false ? '[]' : $payload);
    fclose($pipes[0]);

    stream_set_blocking($pipes[1], false);
    stream_set_blocking($pipes[2], false);

    $stdout = '';
    $stderr = '';
    $deadline = microtime(true) + 180.0; // 180s max batch timeout

    while (true) {
        $stdout .= stream_get_contents($pipes[1]) ?: '';
        $stderr .= stream_get_contents($pipes[2]) ?: '';

        $procStatus = proc_get_status($proc);
        if (!$procStatus['running']) {
            break;
        }

        if ($jobStore->isCancelled($jobId)) {
            proc_terminate($proc, 15); // SIGTERM
            break;
        }

        if (microtime(true) > $deadline) {
            proc_terminate($proc, 15);
            fclose($pipes[1]);
            fclose($pipes[2]);
            proc_close($proc);
            return ['ok' => false, 'items' => [], 'error' => 'Batch timed out after 180s.'];
        }

        usleep(200000); // 200ms poll
    }

    $stdout .= stream_get_contents($pipes[1]) ?: '';
    $stderr .= stream_get_contents($pipes[2]) ?: '';
    fclose($pipes[1]);
    fclose($pipes[2]);
    $exitCode = proc_close($proc);

    if ($stderr !== '') {
        fwrite(STDERR, "[batch stderr] " . $stderr . "\n");
    }

    if ($exitCode !== 0) {
        return ['ok' => false, 'items' => [], 'error' => "Node batch exited with code {$exitCode}: " . trim($stderr)];
    }

    $decoded = json_decode($stdout, true);
    if (!is_array($decoded) || !isset($decoded['items']) || !is_array($decoded['items'])) {
        return ['ok' => false, 'items' => [], 'error' => 'Invalid JSON output from Node pipeline.'];
    }

    return ['ok' => true, 'items' => $decoded['items']];
}

/**
 * @param array<int, array<string, mixed>> $items
 * @return array{total: int, yes: int, no: int, uncertain: int}
 */
function computeSummary(array $items, int $total): array
{
    $yes = 0;
    $no = 0;
    $uncertain = 0;

    foreach ($items as $item) {
        $decision = $item['finalEligibility'] ?? 'UNCERTAIN';
        if ($decision === 'YES') {
            $yes++;
        } elseif ($decision === 'NO') {
            $no++;
        } else {
            $uncertain++;
        }
    }

    return [
        'total' => $total,
        'yes' => $yes,
        'no' => $no,
        'uncertain' => $uncertain,
    ];
}
