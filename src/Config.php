<?php

declare(strict_types=1);

namespace App;

/**
 * Loads environment variables from .env and exposes typed application configuration.
 */
final class Config
{
    private static bool $loaded = false;

    public static function load(string $rootDir): void
    {
        if (self::$loaded) {
            return;
        }
        self::$loaded = true;

        $envPath = rtrim($rootDir, '/') . '/.env';
        if (!is_file($envPath)) {
            return;
        }

        $lines = file($envPath, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
        if ($lines === false) {
            return;
        }

        foreach ($lines as $line) {
            $trimmed = trim($line);
            if ($trimmed === '' || str_starts_with($trimmed, '#')) {
                continue;
            }
            $pos = strpos($trimmed, '=');
            if ($pos === false) {
                continue;
            }
            $key = trim(substr($trimmed, 0, $pos));
            $value = trim(substr($trimmed, $pos + 1));
            $value = trim($value, "\"'");

            if ($key !== '' && getenv($key) === false) {
                putenv("{$key}={$value}");
                $_ENV[$key] = $value;
            }
        }
    }

    public static function get(string $key, string $default = ''): string
    {
        $val = $_ENV[$key] ?? getenv($key);
        if ($val === false || $val === null || $val === '') {
            return $default;
        }
        return (string) $val;
    }

    public static function getInt(string $key, int $default): int
    {
        $val = self::get($key, '');
        return is_numeric($val) ? (int) $val : $default;
    }

    public static function batchSize(): int
    {
        return max(1, min(10, self::getInt('BATCH_SIZE', 5)));
    }

    public static function maxConcurrentJobs(): int
    {
        return max(1, self::getInt('MAX_CONCURRENT_JOBS', 2));
    }

    public static function storageDir(string $rootDir): string
    {
        return rtrim($rootDir, '/') . '/storage';
    }
}
