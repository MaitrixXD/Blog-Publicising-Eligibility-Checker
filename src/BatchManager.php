<?php

declare(strict_types=1);

namespace App;

/**
 * Manages job lifecycle, concurrency limits, detached background worker spawning,
 * cancellation cleanup, and checkpoint-based job recovery.
 */
final class BatchManager
{
    public function __construct(
        private readonly string $rootDir,
        private readonly JobStore $jobStore,
    ) {
    }

    /**
     * @param array{records: array<int, array<string, mixed>>, batches: array<int, array<int, array<string, mixed>>>, domainGroups: array<string, int>, invalidInputs: array<int, array{raw: string, reason: string}>} $processed
     * @return array<string, mixed>
     */
    public function createAndStartJob(array $processed): array
    {
        $maxJobs = Config::maxConcurrentJobs();
        if ($this->jobStore->countActiveJobs() >= $maxJobs) {
            throw new \RuntimeException(
                "Maximum concurrent jobs ({$maxJobs}) reached. Please wait for an active job to finish or cancel one.",
                429
            );
        }

        $jobId = 'job_' . bin2hex(random_bytes(6));
        $totalCount = count($processed['records']);
        $batches = $processed['batches'];

        $jobData = [
            'jobId' => $jobId,
            'status' => $totalCount === 0 ? 'completed' : 'queued',
            'cancelled' => false,
            'workerPid' => null,
            'childPid' => null,
            'totalCount' => $totalCount,
            'completedCount' => 0,
            'batchesCount' => count($batches),
            'currentBatchIndex' => 0,
            'batches' => $batches,
            'domainGroups' => $processed['domainGroups'],
            'invalidInputs' => $processed['invalidInputs'],
            'results' => [],
            'summary' => ['total' => $totalCount, 'yes' => 0, 'no' => 0, 'uncertain' => 0],
            'error' => null,
            'createdAt' => gmdate('c'),
            'updatedAt' => gmdate('c'),
        ];

        $this->jobStore->save($jobId, $jobData);

        if ($totalCount > 0) {
            $this->spawnDetachedWorker($jobId);
        }

        return $jobData;
    }

    /**
     * @return array<string, mixed>|null
     */
    public function cancelJob(string $jobId): ?array
    {
        $job = $this->jobStore->load($jobId);
        if ($job === null) {
            return null;
        }

        if (in_array($job['status'] ?? '', ['completed', 'cancelled'], true)) {
            return $job;
        }

        $job['cancelled'] = true;
        $job['status'] = 'cancelled';
        $this->jobStore->save($jobId, $job);

        // Terminate active child Node process first, then PHP worker if still running
        $childPid = (int) ($job['childPid'] ?? 0);
        if ($childPid > 0 && $this->jobStore->isPidAlive($childPid)) {
            $this->terminatePid($childPid);
        }

        $workerPid = (int) ($job['workerPid'] ?? 0);
        if ($workerPid > 0 && $this->jobStore->isPidAlive($workerPid)) {
            $this->terminatePid($workerPid);
        }

        return $this->jobStore->load($jobId);
    }

    /**
     * Resume an interrupted, failed, or cancelled job from its last saved batch checkpoint.
     *
     * @return array<string, mixed>|null
     */
    public function resumeJob(string $jobId): ?array
    {
        $job = $this->jobStore->load($jobId);
        if ($job === null) {
            return null;
        }

        $status = $job['status'] ?? '';
        if ($status === 'running' || $status === 'queued') {
            return $job;
        }

        $currentBatch = (int) ($job['currentBatchIndex'] ?? 0);
        $batchesCount = count($job['batches'] ?? []);
        if ($currentBatch >= $batchesCount) {
            $job['status'] = 'completed';
            $this->jobStore->save($jobId, $job);
            return $job;
        }

        $maxJobs = Config::maxConcurrentJobs();
        if ($this->jobStore->countActiveJobs() >= $maxJobs) {
            throw new \RuntimeException(
                "Maximum concurrent jobs ({$maxJobs}) reached. Cannot resume right now.",
                429
            );
        }

        $job['cancelled'] = false;
        $job['status'] = 'queued';
        $job['error'] = null;
        $job['workerPid'] = null;
        $job['childPid'] = null;
        $this->jobStore->save($jobId, $job);

        $this->spawnDetachedWorker($jobId);

        return $this->jobStore->load($jobId);
    }

    private function spawnDetachedWorker(string $jobId): void
    {
        $script = escapeshellarg($this->rootDir . '/src/runJob.php');
        $argJob = escapeshellarg($jobId);
        $logFile = escapeshellarg($this->jobStore->logPath($jobId));
        $phpBin = escapeshellarg(PHP_BINARY);

        // Detach completely from web request / SSE lifecycle
        $cmd = "nohup {$phpBin} {$script} {$argJob} >> {$logFile} 2>&1 < /dev/null &";
        exec($cmd);
    }

    private function terminatePid(int $pid): void
    {
        if (function_exists('posix_kill')) {
            @posix_kill($pid, SIGTERM);
            return;
        }
        @exec('kill -TERM ' . $pid . ' 2>/dev/null');
    }
}
