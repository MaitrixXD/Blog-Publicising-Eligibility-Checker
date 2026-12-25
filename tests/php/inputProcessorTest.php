<?php

declare(strict_types=1);

require_once __DIR__ . '/../../src/InputProcessor.php';

use App\InputProcessor;

function assertTrue(bool $cond, string $msg): void
{
    if (!$cond) {
        fwrite(STDERR, "FAIL: {$msg}\n");
        exit(1);
    }
}

$processor = new InputProcessor();

$input = <<<TXT
https://Example.com/
example.com
https://example.com/write-for-us
https://www.example.com/write-for-us/
mailto:test@example.com
not-a-valid-url
https://site2.org
https://site3.org
https://site4.org
https://site5.org
https://site6.org
TXT;

$res = $processor->processText($input, 5);

assertTrue(count($res['invalidInputs']) === 2, 'Should flag mailto: and invalid host as invalid');
assertTrue(count($res['records']) === 7, 'Should exact-URL dedupe while keeping /write-for-us separate from root');
assertTrue(count($res['batches']) === 2, 'Should split 7 records into 2 batches (5 and 2)');
assertTrue(count($res['batches'][0]) === 5, 'First batch should have 5 items');
assertTrue(count($res['batches'][1]) === 2, 'Second batch should have 2 items');

assertTrue($res['records'][0]['domain'] === 'example.com', 'Should normalize domain');
assertTrue($res['records'][0]['isRootDomain'] === true, 'Root URL should have isRootDomain=true');
assertTrue($res['records'][1]['isRootDomain'] === false, 'Subpath URL should have isRootDomain=false');
assertTrue($res['records'][0]['domainGroupSize'] === 2, 'Should group 2 URLs under example.com');
assertTrue($res['records'][0]['id'] === 'site_001', 'Should assign sequential IDs');

echo "PASS: All PHP InputProcessor tests passed.\n";
