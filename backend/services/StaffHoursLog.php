<?php

require_once __DIR__ . '/AccessLogSchema.php';
require_once __DIR__ . '/StaffRoomAccess.php';
require_once __DIR__ . '/StaffWorkHours.php';

/**
 * Remembers, on an access log, the staff hours that let someone in without a
 * schedule: hours_kind (work_hours or room_hours) and the window on that day.
 * It is copied to the log because the hours can be changed later. The exit of
 * that visit carries the same hours. NULL for every other log.
 *
 * Only extra detail: nothing here may ever stop the door, so any failure
 * leaves the log without it.
 */
final class StaffHoursLog
{
    private const KINDS = ['work_hours', 'room_hours'];

    /** Adds the columns when missing. DDL commits implicitly: call outside a transaction. */
    public static function ensureSchema(PDO $pdo): void
    {
        try {
            if ($pdo->inTransaction() || AccessLogSchema::hasColumn($pdo, 'access_log', 'hours_kind')) return;
            $pdo->exec('ALTER TABLE access_log ADD COLUMN hours_kind VARCHAR(20) NULL DEFAULT NULL,
                ADD COLUMN hours_start TIME NULL DEFAULT NULL, ADD COLUMN hours_end TIME NULL DEFAULT NULL');
        } catch (Throwable $error) {
            error_log('Staff hours log columns: ' . $error->getMessage());
        }
    }

    /**
     * Columns to add to a granted log, [] when no staff hours were used.
     * Call before the log is inserted.
     * @param ?string $kind the entry decision's schedule_kind
     * @return array{}|array{hours_kind: string, hours_start: string, hours_end: string}
     */
    public static function fields(PDO $pdo, ?int $userId, ?string $kind, bool $isExit, DateTimeImmutable $at, int $deviceId = 1): array
    {
        if ($userId === null || (!$isExit && !in_array($kind, self::KINDS, true))) return [];
        try {
            if (!AccessLogSchema::hasColumn($pdo, 'access_log', 'hours_kind')) return [];
            $at = $at->setTimezone(new DateTimeZone('Asia/Manila'));
            if ($isExit) return self::openVisit($pdo, $userId, $at);
            $window = $kind === 'work_hours'
                ? (StaffWorkHours::activeForUser($pdo, $userId)[(int) $at->format('N')] ?? null)
                : StaffRoomAccess::hours($pdo, $deviceId);
            return $window === null ? []
                : ['hours_kind' => $kind, 'hours_start' => $window['start'], 'hours_end' => $window['end']];
        } catch (Throwable $error) {
            error_log('Staff hours log: ' . $error->getMessage());
            return [];
        }
    }

    /** The hours of the entry being closed: the latest granted log that day, when it is an IN. */
    private static function openVisit(PDO $pdo, int $userId, DateTimeImmutable $at): array
    {
        $query = $pdo->prepare("SELECT access_type, hours_kind, hours_start, hours_end FROM access_log
            WHERE user_id = ? AND access_status = 'granted' AND access_timestamp >= ? AND access_timestamp <= ?
            ORDER BY access_timestamp DESC, log_id DESC LIMIT 1");
        $query->execute([$userId, $at->format('Y-m-d 00:00:00'), $at->format('Y-m-d H:i:s')]);
        $last = $query->fetch(PDO::FETCH_ASSOC);
        if (!$last || strtoupper((string) $last['access_type']) !== 'IN' || $last['hours_kind'] === null) return [];
        return ['hours_kind' => $last['hours_kind'], 'hours_start' => $last['hours_start'], 'hours_end' => $last['hours_end']];
    }

    /** SQL for the kind and its window ("06:00 AM - 09:00 PM"), as hours_kind and hours_window. */
    public static function select(PDO $pdo): string
    {
        return AccessLogSchema::hasColumn($pdo, 'access_log', 'hours_kind')
            ? "access_log.hours_kind, CONCAT(TIME_FORMAT(access_log.hours_start, '%h:%i %p'), ' - ', TIME_FORMAT(access_log.hours_end, '%h:%i %p')) AS hours_window"
            : 'NULL AS hours_kind, NULL AS hours_window';
    }

    public static function label(?string $kind): ?string
    {
        return match ($kind) {
            'work_hours' => 'Work Hours',
            'room_hours' => 'Room Hours',
            default => null,
        };
    }
}
