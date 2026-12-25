<?php

declare(strict_types=1);

namespace App;

/**
 * Atomic file-backed job persistence in storage/jobs/{jobId}.json.
 * Separates background worker writes from read-only SSE tailing.
 */
final class JobStore
{
    private string $jobsDir;
    private string $logsDir;

    public function __construct(string $storageDir)
    {
        $this->jobsDir = rtrim($storageDir, '/') . '/jobs';
        $this->logsDir = rtrim($storageDir, '/') . '/logs';

        if (!is_dir($this->jobsDir)) {
            mkdir($this->jobsDir, 0775, true);
        }
        if (!is_dir($this->logsDir)) {
            mkdir($this->logsDir, 0775, true);
        }
    }

    public function jobPath(string $jobId): string
    {
        $safeId = preg_replace('/[^a-zA-Z0-9_-]/', '', $jobId) ?? '';
        return $this->jobsDir . '/' . $safeId . '.json';
    }

    public function logPath(string $jobId): string
    {
        $safeId = preg_replace('/[^a-zA-Z0-9_-]/', '', $jobId) ?? '';
        return $this->logsDir . '/' . $safeId . '.log';
    }

    /**
     * @param array<string, mixed> $jobData
     */
    public function save(string $jobId, array $jobData): void
    {
        $jobData['updatedAt'] = gmdate('c');
        $path = $this->jobPath($jobId);
        $tmpPath = $path . '.tmp.' . getmypid();

        $json = json_encode($jobData, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        if ($json === false) {
            throw new \RuntimeException('Failed to encode job JSON.');
        }

        if (file_put_contents($tmpPath, $json, LOCK_EX) === false) {
            throw new \RuntimeException("Failed to write job temp file: {$tmpPath}");
        }

        if (!rename($tmpPath, $path)) {
            @unlink($tmpPath);
            throw new \RuntimeException("Failed to atomically replace job file: {$path}");
        }
    }

    /**
     * @return array<string, mixed>|null
     */
    public function load(string $jobId): ?array
    {
        $path = $this->jobPath($jobId);
        if (!is_file($path)) {
            return null;
        }
        $raw = file_get_contents($path);
        if ($raw === false || $raw === '') {
            return null;
        }
        $decoded = json_decode($raw, true);
        return is_array($decoded) ? $decoded : null;
    }

    public function isCancelled(string $jobId): bool
    {
        $job = $this->load($jobId);
        return (bool) ($job['cancelled'] ?? false);
    }

    public function countActiveJobs(): int
    {
        $files = glob($this->jobsDir . '/*.json') ?: [];
        $active = 0;

        foreach ($files as $file) {
            $raw = @file_get_contents($file);
            if ($raw === false) {
                continue;
            }
            $job = json_decode($raw, true);
            if (!is_array($job)) {
                continue;
            }
            $status = $job['status'] ?? '';
            if ($status !== 'queued' && $status !== 'running') {
                continue;
            }

            // Verify worker PID is actually alive if running so crashed jobs don't block slots
            $pid = (int) ($job['workerPid'] ?? 0);
            if ($status === 'running' && $pid > 0 && !$this->isPidAlive($pid)) {
                $job['status'] = 'failed';
                $job['error'] = 'Worker process terminated unexpectedly.';
                $this->save((string) $job['jobId'], $job);
                continue;
            }

            $active++;
        }

        return $active;
    }

    public function isPidAlive(int $pid): bool
    {
        if ($pid <= 0) {
            return false;
        }
        if (function_exists('posix_kill')) {
            return @posix_kill($pid, 0);
        }
        // Fallback using ps
        $out = [];
        $code = 1;
        @exec('ps -p ' . $pid, $out, $code);
        return $code === 0 && count($out) > 1;
    }
}
