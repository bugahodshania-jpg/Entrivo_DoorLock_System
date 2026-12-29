<?php

require_once __DIR__ . '/../config/connection.php';
require_once __DIR__ . '/StaffRoomAccess.php';

/**
 * Staff work hours: each staff member's own weekly hours (one window per
 * weekday, e.g. Mon-Fri 08:00-17:00), set by a Super Admin. During them the
 * door lets that staff member in without a schedule, online and offline (the
 * door's saved copy lists them as regular windows). They count only while the
 * person is turned on (StaffRoomAccess): turned off, the saved hours are kept
 * but a schedule or an approved override is needed. Once set, they replace
 * the shared staff room hours for that person: outside them (and on days off)
 * they need a schedule or an approved override.
 *
 * Days are ISO weekdays: 1 = Monday ... 7 = Sunday.
 */
final class StaffWorkHours
{
    public const DAY_NAMES = [1 => 'Monday', 2 => 'Tuesday', 3 => 'Wednesday', 4 => 'Thursday', 5 => 'Friday', 6 => 'Saturday', 7 => 'Sunday'];

    /** DDL commits implicitly: call outside a transaction. */
    public static function ensureSchema(PDO $pdo): void
    {
        $pdo->exec('CREATE TABLE IF NOT EXISTS staff_work_hours (
            user_id INT NOT NULL,
            day_of_week TINYINT NOT NULL,
            time_start TIME NOT NULL,
            time_end TIME NOT NULL,
            updated_by INT NULL DEFAULT NULL,
            updated_at DATETIME NOT NULL,
            PRIMARY KEY (user_id, day_of_week)
        )');
    }

    /** @return array<int, array{start: string, end: string}> day => HH:MM:SS window */
    public static function forUser(PDO $pdo, int $userId): array
    {
        return self::forUsers($pdo, [$userId])[$userId] ?? [];
    }

    /**
     * @param list<int>|null $userIds null = everyone with work hours
     * @return array<int, array<int, array{start: string, end: string}>> user => day => window
     */
    public static function forUsers(PDO $pdo, ?array $userIds = null): array
    {
        if ($userIds === []) return [];
        try {
            if ($userIds === null) {
                $rows = $pdo->query('SELECT user_id, day_of_week, time_start, time_end FROM staff_work_hours')->fetchAll(PDO::FETCH_ASSOC);
            } else {
                $ids = array_values(array_unique(array_map('intval', $userIds)));
                $query = $pdo->prepare('SELECT user_id, day_of_week, time_start, time_end FROM staff_work_hours WHERE user_id IN ('
                    . implode(',', array_fill(0, count($ids), '?')) . ')');
                $query->execute($ids);
                $rows = $query->fetchAll(PDO::FETCH_ASSOC);
            }
        } catch (PDOException) {
            return []; // table not created yet: nobody has work hours
        }
        $hours = [];
        foreach ($rows as $row) {
            $day = (int) $row['day_of_week'];
            $start = (string) $row['time_start'];
            $end = (string) $row['time_end'];
            if (!isset(self::DAY_NAMES[$day]) || !self::validTime($start) || !self::validTime($end) || $end <= $start) continue;
            $hours[(int) $row['user_id']][$day] = ['start' => $start, 'end' => $end];
        }
        foreach ($hours as &$days) ksort($days);
        unset($days);
        return $hours;
    }

    /** The hours the door uses now: none while the staff member is turned off. */
    public static function activeForUser(PDO $pdo, int $userId): array
    {
        return StaffRoomAccess::isAllowed($pdo, $userId) ? self::forUser($pdo, $userId) : [];
    }

    /** forUsers(), without the staff members who are turned off. */
    public static function activeForUsers(PDO $pdo, ?array $userIds = null): array
    {
        return array_intersect_key(self::forUsers($pdo, $userIds), array_flip(StaffRoomAccess::allowedUserIds($pdo)));
    }

    /**
     * Replace a staff member's work hours.
     * @param array<int, array{start: string, end: string}> $days day => window (HH:MM or HH:MM:SS); [] clears them
     */
    public static function save(PDO $pdo, int $userId, array $days, int $actorId): void
    {
        self::ensureSchema($pdo);
        $pdo->beginTransaction();
        try {
            $pdo->prepare('DELETE FROM staff_work_hours WHERE user_id = ?')->execute([$userId]);
            $insert = $pdo->prepare('INSERT INTO staff_work_hours (user_id, day_of_week, time_start, time_end, updated_by, updated_at)
                VALUES (?, ?, ?, ?, ?, NOW())');
            foreach ($days as $day => $window) {
                $insert->execute([$userId, $day, $window['start'], $window['end'], $actorId]);
            }
            $pdo->commit();
        } catch (Throwable $error) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            throw $error;
        }
    }

    public static function clear(PDO $pdo, int $userId): void
    {
        try {
            $pdo->prepare('DELETE FROM staff_work_hours WHERE user_id = ?')->execute([$userId]);
        } catch (PDOException) {
            // table not created yet: nothing to clear
        }
    }

    /**
     * Entry decision for a staff member at $now (Asia/Manila), when no
     * schedule applies. Null when they have no work hours today.
     * @return array{granted: bool, reason: string, time_end: ?string}|null
     */
    public static function evaluate(PDO $pdo, int $userId, ?string $role, DateTimeImmutable $now): ?array
    {
        if (strtolower(trim((string) $role)) !== 'staff') return null;
        $now = $now->setTimezone(new DateTimeZone('Asia/Manila'));
        $today = self::activeForUser($pdo, $userId)[(int) $now->format('N')] ?? null;
        if ($today === null) return null;
        $time = $now->format('H:i:s');
        if ($time >= $today['start'] && $time < $today['end']) {
            return ['granted' => true, 'reason' => 'access_granted', 'time_end' => $today['end']];
        }
        return ['granted' => false, 'reason' => $time < $today['start'] ? 'schedule_not_started' : 'expired_schedule', 'time_end' => null];
    }

    /**
     * The hours a staff member sees in their portal, the same ones the door
     * uses: their own, or the staff room hours every day when they are turned
     * on without hours of their own.
     */
    public static function forPortal(PDO $pdo, int $userId): array
    {
        $saved = self::forUser($pdo, $userId);
        $allowed = StaffRoomAccess::isAllowed($pdo, $userId);
        $room = StaffRoomAccess::hours($pdo);
        $usesRoomHours = $allowed && $saved === [] && $room['enabled'];
        $days = $usesRoomHours
            ? array_fill_keys(array_keys(self::DAY_NAMES), ['start' => $room['start'], 'end' => $room['end']])
            : ($allowed ? $saved : []);
        $work = self::describe($days);
        return [
            'workHours' => $work['days'],
            'workHoursSummary' => $work['summary'],
            'usesRoomHours' => $usesRoomHours,
            // Hours are saved, but a Super Admin turned them off.
            'workHoursOff' => $saved !== [] && !$allowed,
            'today' => (int) (new DateTimeImmutable('now', new DateTimeZone('Asia/Manila')))->format('N'),
            'roomHours' => [
                'allowed' => $allowed,
                'enabled' => $room['enabled'],
                'label' => self::label($room['start']) . ' – ' . self::label($room['end']),
            ],
        ];
    }

    /**
     * For the portal: each weekday with its window or null, plus a one-line summary.
     * @return array{days: list<array{day: int, name: string, start: ?string, end: ?string, label: ?string}>, summary: string}
     */
    public static function describe(array $days): array
    {
        $list = [];
        foreach (self::DAY_NAMES as $day => $name) {
            $window = $days[$day] ?? null;
            $list[] = [
                'day' => $day,
                'name' => $name,
                'start' => $window ? substr($window['start'], 0, 5) : null,
                'end' => $window ? substr($window['end'], 0, 5) : null,
                'label' => $window ? self::label($window['start']) . ' – ' . self::label($window['end']) : null,
            ];
        }
        return ['days' => $list, 'summary' => self::summary($days)];
    }

    /** "Mon–Fri 8:00 AM – 5:00 PM, Sat 8:00 AM – 12:00 PM" ("" when none). */
    public static function summary(array $days): string
    {
        $groups = [];
        foreach (self::DAY_NAMES as $day => $name) {
            if (!isset($days[$day])) continue;
            $label = self::label($days[$day]['start']) . ' – ' . self::label($days[$day]['end']);
            $last = count($groups) - 1;
            if ($last >= 0 && $groups[$last]['label'] === $label && $groups[$last]['to'] === $day - 1) {
                $groups[$last]['to'] = $day;
            } else {
                $groups[] = ['from' => $day, 'to' => $day, 'label' => $label];
            }
        }
        return implode(', ', array_map(static function (array $group): string {
            $from = substr(self::DAY_NAMES[$group['from']], 0, 3);
            $to = substr(self::DAY_NAMES[$group['to']], 0, 3);
            return ($group['from'] === $group['to'] ? $from : $from . '–' . $to) . ' ' . $group['label'];
        }, $groups));
    }

    public static function validTime(string $value): bool
    {
        return preg_match('/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/D', $value) === 1;
    }

    /** "08:00:00" -> "8:00 AM" */
    public static function label(string $time): string
    {
        return (new DateTimeImmutable('2000-01-01 ' . $time))->format('g:i A');
    }
}
