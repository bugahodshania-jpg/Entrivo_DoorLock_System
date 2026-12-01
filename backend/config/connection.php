<?php

/**
 * Shared DB connection + Asia/Manila timezone bootstrap.
 * All API/model code should use entrivo_pdo() so NOW()/TIMESTAMP/DATETIME
 * and PHP date() stay aligned to Asia/Manila (+08:00).
 */

date_default_timezone_set('Asia/Manila');

if (!defined('ENTRIVO_TIMEZONE')) {
    define('ENTRIVO_TIMEZONE', 'Asia/Manila');
    define('ENTRIVO_TIMEZONE_OFFSET', '+08:00');
}

function entrivo_db_config(): array
{
    static $config = null;

    if ($config === null) {
        $config = require __DIR__ . '/database.php';
    }

    return $config;
}

function entrivo_pdo(): PDO
{
    static $pdo = null;

    if ($pdo instanceof PDO) {
        return $pdo;
    }

    $config = entrivo_db_config();
    $dsn = sprintf(
        'mysql:host=%s;port=%s;dbname=%s;charset=%s',
        $config['host'],
        $config['port'],
        $config['database'],
        $config['charset']
    );

    $pdo = new PDO($dsn, $config['username'], $config['password'], [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);

    $pdo->exec("SET time_zone = '" . ENTRIVO_TIMEZONE_OFFSET . "'");

    return $pdo;
}

/**
 * Forget every door's cached offline-schedule version, so the next door
 * heartbeat rebuilds it and the door downloads the new copy right away.
 */
function entrivo_forget_door_access_cache_versions(): void
{
    foreach (glob(sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'entrivo_door_access_cache_*.json') ?: [] as $file) {
        @unlink($file);
    }
}

// Any portal change (schedules, overrides, users, cards, fingerprints, room
// hours, privileges...) can change who the door lets in. After a successful
// write request, drop the cached versions so the door picks it up within one
// heartbeat instead of up to a minute later. The door's own heartbeat and copy
// download are excluded, or the cache would never be reused.
if (PHP_SAPI !== 'cli' && !defined('ENTRIVO_DOOR_CACHE_HOOK')) {
    define('ENTRIVO_DOOR_CACHE_HOOK', true);
    $entrivoMethod = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
    $entrivoScript = basename($_SERVER['SCRIPT_NAME'] ?? '');
    if (in_array($entrivoMethod, ['POST', 'PUT', 'PATCH', 'DELETE'], true)
        && !in_array($entrivoScript, ['door_status_device.php', 'door_access_cache.php'], true)) {
        register_shutdown_function(static function (): void {
            $code = http_response_code();
            if ($code === false || $code < 400) entrivo_forget_door_access_cache_versions();
        });
    }
    unset($entrivoMethod, $entrivoScript);
}

function entrivo_now(): string
{
    return (new DateTimeImmutable('now', new DateTimeZone(ENTRIVO_TIMEZONE)))->format('Y-m-d H:i:s');
}

function entrivo_today(): string
{
    return (new DateTimeImmutable('now', new DateTimeZone(ENTRIVO_TIMEZONE)))->format('Y-m-d');
}
