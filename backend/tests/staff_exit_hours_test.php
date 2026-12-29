<?php

// Leaving after a schedule or override ends is EXTENDED only once the staff
// member's own work hours (or allowed room hours) are over too, both in the
// door's exit log and in the Extended Access report.
require_once dirname(__DIR__) . '/config/connection.php';
require_once dirname(__DIR__) . '/services/ScheduleAccessPolicy.php';
require_once dirname(__DIR__) . '/services/ReportsService.php';

function expectExit(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

$pdo = entrivo_pdo();
$tables = ['users', 'staff_work_hours', 'staff_room_access', 'door_controller_controls', 'schedules', 'access_overrides', 'access_log'];
try {
    // Connection-local shadow tables: real accounts, schedules and logs are never touched.
    $pdo->exec('CREATE TEMPORARY TABLE users (id INT PRIMARY KEY, role VARCHAR(20)) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE staff_work_hours (user_id INT, day_of_week TINYINT, time_start TIME, time_end TIME, PRIMARY KEY (user_id, day_of_week)) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE staff_room_access (user_id INT PRIMARY KEY) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE door_controller_controls (device_id INT PRIMARY KEY, room_hours_start TIME NULL, room_hours_end TIME NULL, room_hours_enabled TINYINT(1) NOT NULL DEFAULT 1) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE schedules (schedule_id INT PRIMARY KEY, user_id INT, schedule_type VARCHAR(20), schedule_kind VARCHAR(20),
        schedule_date DATE NULL, time_start TIME, time_end TIME, status VARCHAR(20)) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE access_overrides (override_id INT PRIMARY KEY, user_id INT) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE access_log (log_id INT PRIMARY KEY AUTO_INCREMENT, user_id INT, schedule_id INT NULL, override_id INT NULL,
        access_type VARCHAR(5), access_status VARCHAR(10), denial_reason VARCHAR(40) NULL, access_timestamp DATETIME) ENGINE=InnoDB');

    // 1: staff with work hours, 2: faculty, 3: staff on room hours only, 4: staff with neither.
    $pdo->exec("INSERT INTO users VALUES (1, 'staff'), (2, 'faculty'), (3, 'staff'), (4, 'staff')");
    // Monday 08:00-17:00. Faculty rows are ignored: work hours are for staff only.
    $pdo->exec("INSERT INTO staff_work_hours VALUES (1, 1, '08:00:00', '17:00:00'), (2, 1, '08:00:00', '17:00:00')");
    $pdo->exec("INSERT INTO staff_room_access VALUES (1), (3)");
    $pdo->exec("INSERT INTO door_controller_controls VALUES (1, '07:00:00', '19:00:00', 1)");

    $policy = new ScheduleAccessPolicy($pdo);
    $id = 0;
    // Enter on an override at its start, then leave at $exit.
    $leave = function (int $userId, string $date, string $start, string $end, string $exit) use ($pdo, $policy, &$id): array {
        $id++;
        $pdo->exec('DELETE FROM access_log');
        $pdo->prepare("INSERT INTO schedules VALUES (?, ?, 'single', 'override', ?, ?, ?, 'approved')")->execute([$id, $userId, $date, $start, $end]);
        $pdo->prepare("INSERT INTO access_log (user_id, schedule_id, access_type, access_status, access_timestamp) VALUES (?, ?, 'IN', 'granted', ?)")
            ->execute([$userId, $id, "$date $start"]);
        return $policy->exitContext($userId, new DateTimeImmutable("$date $exit", new DateTimeZone('Asia/Manila')));
    };
    $monday = '2026-11-09';
    $saturday = '2026-11-14';

    $onDuty = $leave(1, $monday, '10:00:00', '11:00:00', '14:00:00');
    expectExit(!$onDuty['extended'] && $onDuty['extended_minutes'] === 0 && $onDuty['scheduled_end'] === '5:00 PM' && $onDuty['schedule_kind'] === 'override',
        'Leaving at 14:00 while still on duty is not extended. Got ' . json_encode($onDuty));
    $afterDuty = $leave(1, $monday, '10:00:00', '11:00:00', '17:30:00');
    expectExit($afterDuty['extended'] && $afterDuty['extended_minutes'] === 30, 'After work hours only the time past 17:00 counts. Got ' . json_encode($afterDuty));
    $evening = $leave(1, $monday, '17:00:00', '20:00:00', '20:10:00');
    expectExit($evening['extended'] && $evening['extended_minutes'] === 10 && $evening['scheduled_end'] === '8:00 PM', 'An override after work ends at its own time. Got ' . json_encode($evening));
    $early = $leave(1, $monday, '06:00:00', '07:00:00', '07:20:00');
    expectExit($early['extended'] && $early['extended_minutes'] === 20, 'Work hours that have not started do not cover it. Got ' . json_encode($early));
    $dayOff = $leave(1, $saturday, '09:00:00', '12:00:00', '12:15:00');
    expectExit($dayOff['extended'] && $dayOff['extended_minutes'] === 15, 'On a day off only the override counts (work hours replace room hours). Got ' . json_encode($dayOff));
    expectExit($leave(2, $monday, '10:00:00', '11:00:00', '14:00:00')['extended'], 'Faculty have no work hours: extended.');
    expectExit(!$leave(3, $saturday, '10:00:00', '11:00:00', '14:00:00')['extended'], 'Staff allowed in the room hours are not extended during them.');
    expectExit($leave(4, $monday, '10:00:00', '11:00:00', '14:00:00')['extended'], 'Staff without either are extended.');
    $pdo->exec('UPDATE door_controller_controls SET room_hours_enabled = 0');
    expectExit($leave(3, $saturday, '10:00:00', '11:00:00', '14:00:00')['extended'], 'Room hours turned off: extended.');

    // The Extended Access report follows the same rule.
    $report = function (int $exitMinutes, string $role = 'staff') use ($pdo, $monday): array {
        $log = ['userId' => 1, 'date' => $monday, 'status' => 'granted', 'scheduleId' => 77];
        $method = new ReflectionMethod(ReportsService::class, 'buildExtendedAccess');
        $method->setAccessible(true);
        return $method->invoke(new ReportsService($pdo), [
            $log + ['accessType' => 'IN', 'minutes' => 600],
            $log + ['accessType' => 'OUT', 'minutes' => $exitMinutes],
        ], [[
            'id' => '77', 'scheduleId' => 77, 'userId' => 1, 'userName' => 'A', 'role' => $role, 'date' => $monday,
            'start' => 600, 'end' => 660, 'startLabel' => '10:00 AM', 'endLabel' => '11:00 AM', 'timeEnd' => '11:00:00',
        ]], true)['rows'][0];
    };
    expectExit($report(840)['status'] === 'On Time', 'Report: leaving at 14:00 on duty is on time. Got ' . json_encode($report(840)));
    expectExit($report(1050)['status'] === 'Extended' && $report(1050)['extendedBy'] === $report(690, 'faculty')['extendedBy'],
        'Report: 17:30 is 30 minutes past the work hours. Got ' . json_encode($report(1050)));
    expectExit($report(840, 'faculty')['status'] === 'Extended', 'Report: faculty stay extended past the schedule.');

    echo "PASS: an exit after an override ends is extended only past the staff member's work hours or allowed room hours, at the door and in the report.\n";
} finally {
    foreach ($tables as $table) $pdo->exec('DROP TEMPORARY TABLE IF EXISTS ' . $table);
}
