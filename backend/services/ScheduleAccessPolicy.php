<?php

require_once __DIR__ . '/ScheduleStatusService.php';
require_once __DIR__ . '/StaffRoomAccess.php';
require_once __DIR__ . '/StaffWorkHours.php';
require_once __DIR__ . '/AdminDoorAccess.php';

/**
 * Schedule part of a door-entry decision, shared by fingerprint and RFID.
 *
 * Only the authenticated user's own schedules are considered. A schedule is
 * valid when it is approved, occurs on the current date (single date or
 * recurrence), and the current time is inside [time_start, time_end).
 *
 * REGULAR has priority: a valid REGULAR schedule grants as REGULAR even when
 * an OVERRIDE is also valid. Otherwise a valid OVERRIDE grants as OVERRIDE.
 * An override never disables a regular schedule: a regular stamped with
 * overridden_by_schedule_id is still a valid REGULAR schedule.
 */
final class ScheduleAccessPolicy
{
    /** Roles whose active account and registered credential are a permanent override. */
    public const PERMANENT_OVERRIDE_ROLES = ['admin', 'super_admin'];

    public function __construct(private PDO $pdo)
    {
    }

    /**
     * Door ENTRY rule by role (the credential and active account are checked
     * by the caller first):
     *  - faculty / staff: a current approved REGULAR or OVERRIDE schedule.
     *    Staff a Super Admin turned on (StaffRoomAccess) may also enter
     *    during their own weekly work hours (StaffWorkHours) or, when none
     *    are set, during the room's daily hours.
     *  - student: a current approved OVERRIDE schedule only; a regular
     *    schedule or a registered credential alone never opens the room.
     *  - admin / super_admin: permanent override, no schedule needed. A
     *    schedule that is valid right now is still linked for the logs. An
     *    Admin a Super Admin set to "needs a schedule" follows the faculty rule.
     * A missing role (legacy schema) follows the faculty/staff rule.
     *
     * @return array{granted: bool, reason: string, message: string,
     *     schedule_id: ?int, override_id: ?int, schedule_kind: ?string}
     */
    public function evaluateEntry(int $userId, ?string $role, DateTimeImmutable $now, ?int $deviceId = null): array
    {
        $role = strtolower(trim((string) $role));
        // Scheduling turned Off in the portal: any active registered account
        // enters (the caller has already checked the credential and account).
        if ($deviceId !== null) {
            require_once __DIR__ . '/DoorControlService.php';
            if (DoorControlService::scheduleMode($this->pdo, $deviceId) === 'off') {
                return [
                    'time_end' => null,
                    'granted' => true,
                    'reason' => 'access_granted',
                    'message' => 'Access granted: scheduling is turned off.',
                    'schedule_id' => null,
                    'override_id' => null,
                    'schedule_kind' => 'schedule_off',
                ];
            }
        }
        if ($role === 'student') {
            return $this->evaluate($userId, $now, true);
        }
        $schedule = $this->evaluate($userId, $now);
        if ($schedule['granted']) {
            return $schedule;
        }
        // Staff: their own weekly work hours set by a Super Admin, no schedule needed.
        // Once set, they replace the shared room hours for that person, so a
        // day off or a time outside them needs a schedule or an override.
        $hasWorkHours = $role === 'staff' && StaffWorkHours::activeForUser($this->pdo, $userId) !== [];
        $work = $hasWorkHours ? StaffWorkHours::evaluate($this->pdo, $userId, $role, $now) : null;
        if ($work !== null && $work['granted']) {
            return [
                'time_end' => $work['time_end'],
                'granted' => true,
                'reason' => 'access_granted',
                'message' => 'Access granted: staff work hours (until ' . StaffWorkHours::label($work['time_end']) . ').',
                'schedule_id' => null,
                'override_id' => null,
                'schedule_kind' => 'work_hours',
            ];
        }
        // Staff a Super Admin allowed: the room's daily hours, no schedule needed.
        $room = $hasWorkHours ? null : StaffRoomAccess::evaluate($this->pdo, $userId, $role, $now, $deviceId ?? 1);
        if ($room !== null && $room['granted']) {
            return [
                'time_end' => $room['time_end'],
                'granted' => true,
                'reason' => 'access_granted',
                'message' => 'Access granted: staff room hours (until ' . StaffRoomAccess::label($room['time_end']) . ').',
                'schedule_id' => null,
                'override_id' => null,
                'schedule_kind' => 'room_hours',
            ];
        }
        if ($hasWorkHours && $work === null && $schedule['reason'] === 'no_schedule') {
            $schedule['message'] = 'Today is your day off. You need a schedule or an approved override to enter.';
        } elseif ($work !== null && $schedule['reason'] === 'no_schedule') {
            // Outside today's work hours: say whether they have not started or have ended.
            $schedule['reason'] = $work['reason'];
            $schedule['message'] = $work['reason'] === 'schedule_not_started'
                ? 'Your work hours have not started yet.' : 'Your work hours have ended for today.';
        } elseif ($room !== null && $schedule['reason'] === 'no_schedule') {
            // Outside the room hours: say whether they have not started or have ended.
            $schedule['reason'] = $room['reason'];
            $schedule['message'] = $room['reason'] === 'schedule_not_started'
                ? 'Staff room hours have not started yet.' : 'Staff room hours have ended for today.';
        }
        // A Super Admin can set an Admin to need a schedule (AdminDoorAccess).
        if (!in_array($role, self::PERMANENT_OVERRIDE_ROLES, true)
            || !AdminDoorAccess::entersAnyTime($this->pdo, $userId, $role)) {
            return $schedule;
        }
        return [
            'time_end' => null,
            'granted' => true,
            'reason' => 'access_granted',
            'message' => 'Access granted: ' . ($role === 'super_admin' ? 'super admin' : 'admin') . ' permanent override.',
            'schedule_id' => null,
            'override_id' => null,
            'schedule_kind' => 'permanent_override',
        ];
    }

    /**
     * With $overrideOnly, regular schedules are ignored (students).
     *
     * @return array{granted: bool, reason: string, message: string,
     *     schedule_id: ?int, override_id: ?int, schedule_kind: ?string}
     */
    public function evaluate(int $userId, DateTimeImmutable $now, bool $overrideOnly = false): array
    {
        $now = $now->setTimezone(new DateTimeZone('Asia/Manila'));
        $date = $now->format('Y-m-d');
        $time = $now->format('H:i:s');

        $statement = $this->pdo->prepare('SELECT * FROM schedules WHERE user_id = ? ORDER BY schedule_id ASC FOR SHARE');
        $statement->execute([$userId]);

        $override = null;
        $futureToday = false;
        $endedToday = false;
        foreach ($statement->fetchAll(PDO::FETCH_ASSOC) as $schedule) {
            if ((int) $schedule['user_id'] !== $userId
                || ScheduleStatusService::normalizeStatus($schedule['status'] ?? null) !== 'approved'
                || !self::occursOn($schedule, $date)) {
                continue;
            }
            $start = (string) $schedule['time_start'];
            $end = (string) $schedule['time_end'];
            if (!preg_match('/^\d{2}:\d{2}:\d{2}$/', $start) || !preg_match('/^\d{2}:\d{2}:\d{2}$/', $end) || $end <= $start) {
                continue;
            }
            $isOverride = strtolower(trim((string) $schedule['status'])) === 'overridden'
                || strtolower(trim((string) ($schedule['schedule_kind'] ?? 'regular'))) === 'override';
            if ($overrideOnly && !$isOverride) {
                continue;
            }
            $futureToday = $futureToday || $time < $start;
            $endedToday = $endedToday || $time >= $end;
            if ($time < $start || $time >= $end) {
                continue;
            }

            if (!$isOverride) {
                return $this->grant('regular', (int) $schedule['schedule_id'], null, $end);
            }
            if ($override === null) {
                $overrideId = $this->approvedOverrideId($userId, $date . ' ' . $start, $date . ' ' . $end);
                if ($overrideId !== null) {
                    $override = ['schedule_id' => (int) $schedule['schedule_id'], 'override_id' => $overrideId, 'time_end' => $end];
                }
            }
        }

        if ($override !== null) {
            return $this->grant('override', $override['schedule_id'], $override['override_id'], $override['time_end']);
        }

        $reason = $futureToday ? 'schedule_not_started' : ($endedToday ? 'expired_schedule' : 'no_schedule');
        return [
            'granted' => false,
            'reason' => $reason,
            'message' => $overrideOnly
                ? match ($reason) {
                    'schedule_not_started' => 'The approved override schedule has not started yet.',
                    'expired_schedule' => 'The approved override schedule has already ended.',
                    default => 'Students can enter only during an approved override schedule for this room.',
                }
                : match ($reason) {
                    'schedule_not_started' => 'The approved access schedule has not started yet.',
                    'expired_schedule' => 'The approved access schedule has already ended.',
                    default => 'There is no current approved access schedule for this account.',
                },
            'schedule_id' => null,
            'override_id' => null,
            'schedule_kind' => null,
        ];
    }

    /**
     * The user's open session today: their latest granted access is an IN
     * (they entered and have not exited). Returns that IN log, or null.
     */
    public function openSession(int $userId, DateTimeImmutable $now): ?array
    {
        if (!$this->hasAccessType()) {
            return null;
        }
        $now = $now->setTimezone(new DateTimeZone('Asia/Manila'));
        $statement = $this->pdo->prepare(
            "SELECT log_id, schedule_id, override_id, access_type FROM access_log
             WHERE user_id = ? AND access_status = 'granted'
               AND access_timestamp >= ? AND access_timestamp <= ?
             ORDER BY access_timestamp DESC, log_id DESC LIMIT 1"
        );
        $statement->execute([$userId, $now->format('Y-m-d 00:00:00'), $now->format('Y-m-d H:i:s')]);
        $last = $statement->fetch(PDO::FETCH_ASSOC);
        return $last && strtoupper((string) $last['access_type']) === 'IN' ? $last : null;
    }

    /**
     * Exit (OUT) details. Exit is never refused for a schedule reason: whoever
     * is inside must always be able to leave. The exit is linked to the
     * session the user entered on; when that schedule has already ended the
     * exit is EXTENDED and the extra minutes are reported. Staff still in
     * their work hours or room hours are not extended (allowedUntil()).
     *
     * @return array{message: string, schedule_id: ?int, override_id: ?int,
     *     schedule_kind: ?string, extended: bool, extended_minutes: int, scheduled_end: ?string}
     */
    public function exitContext(int $userId, DateTimeImmutable $now): array
    {
        $now = $now->setTimezone(new DateTimeZone('Asia/Manila'));
        $context = [
            'message' => 'Exit recorded.',
            'schedule_id' => null,
            'override_id' => null,
            'schedule_kind' => null,
            'extended' => false,
            'extended_minutes' => 0,
            'scheduled_end' => null,
        ];

        $session = $this->openSession($userId, $now);
        $scheduleId = $session !== null ? (int) ($session['schedule_id'] ?? 0) : 0;
        $overrideId = $session !== null && $session['override_id'] !== null ? (int) $session['override_id'] : null;
        if ($scheduleId <= 0) {
            // No linked entry: fall back to a schedule that is valid right now.
            $current = $this->evaluate($userId, $now);
            if (!$current['granted']) {
                return $context;
            }
            $scheduleId = (int) $current['schedule_id'];
            $overrideId = $current['override_id'];
        }

        $statement = $this->pdo->prepare('SELECT * FROM schedules WHERE schedule_id = ? AND user_id = ?');
        $statement->execute([$scheduleId, $userId]);
        $schedule = $statement->fetch(PDO::FETCH_ASSOC);
        if (!$schedule) {
            return $context;
        }
        $isOverride = strtolower(trim((string) $schedule['status'])) === 'overridden'
            || strtolower(trim((string) ($schedule['schedule_kind'] ?? 'regular'))) === 'override';
        $context['schedule_id'] = $scheduleId;
        $context['override_id'] = $overrideId;
        $context['schedule_kind'] = $isOverride ? 'override' : 'regular';

        $scheduleEnd = (string) $schedule['time_end'];
        if (preg_match('/^\d{2}:\d{2}:\d{2}$/', $scheduleEnd)) {
            $end = $this->allowedUntil($userId, $this->roleOf($userId), $now->format('Y-m-d'), $scheduleEnd);
            $endAt = new DateTimeImmutable($now->format('Y-m-d') . ' ' . $end, new DateTimeZone('Asia/Manila'));
            $context['scheduled_end'] = $endAt->format('g:i A');
            if ($now > $endAt) {
                $minutes = max(1, intdiv($now->getTimestamp() - $endAt->getTimestamp() + 59, 60));
                $context['extended'] = true;
                $context['extended_minutes'] = $minutes;
                $context['message'] = 'Exit recorded as EXTENDED access: ' . $minutes . ' min after the '
                    . $context['scheduled_end'] . ($end === $scheduleEnd ? ' schedule end.' : ' end of staff hours.');
                return $context;
            }
            if ($now->format('H:i:s') > $scheduleEnd) {
                $context['message'] = 'Exit recorded within the staff hours (until ' . $context['scheduled_end'] . ').';
                return $context;
            }
        }
        $context['message'] = 'Exit recorded within the ' . strtoupper($context['schedule_kind']) . ' schedule.';
        return $context;
    }

    /**
     * How long someone may stay on $date when their schedule ends at $timeEnd
     * (HH:MM:SS): that end, or the end of the staff work hours (or, without
     * any, the staff room hours) when those are still running at that moment.
     */
    public function allowedUntil(int $userId, ?string $role, string $date, string $timeEnd): string
    {
        if (strtolower(trim((string) $role)) !== 'staff') {
            return $timeEnd;
        }
        $work = StaffWorkHours::activeForUser($this->pdo, $userId);
        if ($work !== []) {
            $window = $work[(int) (new DateTimeImmutable($date))->format('N')] ?? null;
        } else {
            $hours = StaffRoomAccess::hours($this->pdo);
            $window = $hours['enabled'] && StaffRoomAccess::isAllowed($this->pdo, $userId) ? $hours : null;
        }
        return $window !== null && $window['start'] <= $timeEnd && $window['end'] > $timeEnd ? $window['end'] : $timeEnd;
    }

    private function roleOf(int $userId): ?string
    {
        try {
            $query = $this->pdo->prepare('SELECT role FROM users WHERE id = ?');
            $query->execute([$userId]);
            $role = $query->fetchColumn();
            return is_string($role) ? $role : null;
        } catch (PDOException) {
            return null; // legacy schema without roles
        }
    }

    /** Response and log fields of an exit decision. */
    public static function exitFields(array $exit): array
    {
        return [
            'schedule_id' => $exit['schedule_id'],
            'override_id' => $exit['override_id'],
            'schedule_kind' => $exit['schedule_kind'],
            'extended' => $exit['extended'],
            'extended_minutes' => $exit['extended_minutes'],
            'scheduled_end' => $exit['scheduled_end'],
        ];
    }

    private ?bool $hasAccessType = null;

    private function hasAccessType(): bool
    {
        return $this->hasAccessType ??= (bool) $this->pdo->query("SHOW COLUMNS FROM access_log LIKE 'access_type'")->fetch();
    }

    /**
     * The user's approved schedules on one date, the same set evaluate() checks
     * (approved status, occurs on that date, valid time window), earliest first.
     * Read-only; used to show "Schedule today" in the live Access Status modal.
     *
     * @return list<array{schedule_id: int, time_start: string, time_end: string, kind: string}>
     */
    public function schedulesOn(int $userId, string $date): array
    {
        $statement = $this->pdo->prepare('SELECT * FROM schedules WHERE user_id = ? ORDER BY time_start ASC, schedule_id ASC');
        $statement->execute([$userId]);
        $result = [];
        foreach ($statement->fetchAll(PDO::FETCH_ASSOC) as $schedule) {
            $start = (string) $schedule['time_start'];
            $end = (string) $schedule['time_end'];
            if (ScheduleStatusService::normalizeStatus($schedule['status'] ?? null) !== 'approved'
                || !self::occursOn($schedule, $date)
                || !preg_match('/^\d{2}:\d{2}:\d{2}$/', $start) || !preg_match('/^\d{2}:\d{2}:\d{2}$/', $end) || $end <= $start) {
                continue;
            }
            $isOverride = strtolower(trim((string) $schedule['status'])) === 'overridden'
                || strtolower(trim((string) ($schedule['schedule_kind'] ?? 'regular'))) === 'override';
            $result[] = [
                'schedule_id' => (int) $schedule['schedule_id'],
                'time_start' => $start,
                'time_end' => $end,
                'kind' => $isOverride ? 'override' : 'regular',
            ];
        }
        return $result;
    }

    public static function occursOn(array $schedule, string $date): bool
    {
        if (($schedule['schedule_type'] ?? null) === 'single') {
            return (string) $schedule['schedule_date'] === $date;
        }
        if (($schedule['schedule_type'] ?? null) !== 'recurring' || empty($schedule['start_date']) || empty($schedule['end_date'])
            || $date < $schedule['start_date'] || $date > $schedule['end_date']) {
            return false;
        }
        $day = (new DateTimeImmutable($date, new DateTimeZone('Asia/Manila')))->format('l');
        if ($schedule['repeat_type'] === 'daily') {
            return true;
        }
        if ($schedule['repeat_type'] === 'weekly') {
            $named = trim((string) ($schedule['repeat_day'] ?? ''));
            $expected = $named !== '' ? $named : (new DateTimeImmutable($schedule['start_date'], new DateTimeZone('Asia/Manila')))->format('l');
            return strcasecmp($day, $expected) === 0;
        }
        if ($schedule['repeat_type'] === 'weekly_selected') {
            $days = json_decode((string) ($schedule['repeat_days'] ?? '[]'), true);
            if (is_array($days)) {
                foreach ($days as $selected) {
                    if (is_string($selected) && strcasecmp($day, $selected) === 0) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /** The override schedule and its approved request must both still exist. */
    public function approvedOverrideId(int $userId, string $start, string $end): ?int
    {
        $approval = $this->pdo->prepare(
            'SELECT override_id FROM access_overrides
             WHERE user_id = ? AND approved_by IS NOT NULL
               AND override_start = ? AND override_end = ?
             ORDER BY override_id ASC LIMIT 1 FOR SHARE'
        );
        $approval->execute([$userId, $start, $end]);
        $overrideId = $approval->fetchColumn();
        return $overrideId ? (int) $overrideId : null;
    }

    /**
     * End time (HH:MM:SS) of the schedule the door was last opened on today,
     * read fresh from the schedule, so an edited end time reaches the door
     * controller's 15-minute reminder. Null when the latest entry has no
     * schedule (e.g. permanent override) or that schedule no longer applies today.
     */
    public function currentDoorSessionEnd(DateTimeImmutable $now): ?string
    {
        if (!$this->hasAccessType()) return null;
        $now = $now->setTimezone(new DateTimeZone('Asia/Manila'));
        $statement = $this->pdo->prepare(
            "SELECT schedule_id FROM access_log
             WHERE access_status = 'granted' AND (access_type IS NULL OR access_type <> 'OUT')
               AND access_timestamp >= ? AND access_timestamp <= ?
             ORDER BY access_timestamp DESC, log_id DESC LIMIT 1"
        );
        $statement->execute([$now->format('Y-m-d 00:00:00'), $now->format('Y-m-d H:i:s')]);
        $scheduleId = (int) ($statement->fetchColumn() ?: 0);
        if ($scheduleId <= 0) return null;
        $statement = $this->pdo->prepare('SELECT * FROM schedules WHERE schedule_id = ?');
        $statement->execute([$scheduleId]);
        $schedule = $statement->fetch(PDO::FETCH_ASSOC);
        $end = $schedule ? (string) $schedule['time_end'] : '';
        if (!$schedule || ScheduleStatusService::normalizeStatus($schedule['status'] ?? null) !== 'approved'
            || !self::occursOn($schedule, $now->format('Y-m-d')) || !preg_match('/^\d{2}:\d{2}:\d{2}$/', $end)) {
            return null;
        }
        return $end;
    }

    /**
     * Fields the door controller needs to plan the 15-minute reminder from the
     * schedule itself: the end as a Unix time (null when unknown or past) and
     * the server's current Unix time, which also sets the controller's clock.
     */
    public static function reminderFields(?string $timeEnd, DateTimeImmutable $now): array
    {
        $left = self::secondsLeft($timeEnd, $now);
        return [
            'seconds_remaining' => $left,
            'schedule_end_epoch' => $left !== null ? $now->getTimestamp() + $left : null,
            'server_time_epoch' => $now->getTimestamp(),
        ];
    }

    public static function secondsLeft(?string $timeEnd, DateTimeImmutable $now): ?int
    {
        if (!is_string($timeEnd) || !preg_match('/^\d{2}:\d{2}:\d{2}$/', $timeEnd)) return null;
        $now = $now->setTimezone(new DateTimeZone('Asia/Manila'));
        $end = new DateTimeImmutable($now->format('Y-m-d') . ' ' . $timeEnd, new DateTimeZone('Asia/Manila'));
        $seconds = $end->getTimestamp() - $now->getTimestamp();
        return $seconds > 0 ? $seconds : null;
    }

    private function grant(string $kind, int $scheduleId, ?int $overrideId, string $timeEnd): array
    {
        return [
            'time_end' => $timeEnd,
            'granted' => true,
            'reason' => 'access_granted',
            'message' => $kind === 'regular'
                ? 'Access granted for the current REGULAR schedule.'
                : 'Access granted for the current OVERRIDE schedule.',
            'schedule_id' => $scheduleId,
            'override_id' => $overrideId,
            'schedule_kind' => $kind,
        ];
    }
}
