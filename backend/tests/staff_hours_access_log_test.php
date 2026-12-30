<?php

// Staff entering on their work hours (or the staff room hours) are logged with
// the time, IN / OUT and the hours that let them in: fingerprint, RFID card and
// offline uploads. Later changes to the hours never change an old log.
require_once dirname(__DIR__) . '/services/CombinedDoorAccessService.php';

function expectHoursLog(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

$pdo = entrivo_pdo();
putenv('DOOR_EMERGENCY_RFID_UIDS');
$tables = ['direct_fingerprint_import_jobs', 'rfid_scan_log', 'door_emergency_cards', 'fingerprint_devices', 'users', 'rfid_cards', 'fingerprints',
    'fingerprint_enrollment_jobs', 'schedules', 'access_overrides', 'access_log', 'fingerprint_sensor_slots', 'staff_work_hours', 'staff_room_access',
    'door_controller_controls', 'door_event_log'];
$template = str_repeat("\x44\x45", 256);
$zone = new DateTimeZone('Asia/Manila');
try {
    // Connection-local shadow tables: real accounts, credentials, hours and logs are never touched.
    $make = static fn (string $name, string $columns) => $pdo->exec("CREATE TEMPORARY TABLE {$name} ({$columns}) ENGINE=InnoDB");
    $make('fingerprint_sensor_slots', "device_id INT, slot INT, state VARCHAR(20) DEFAULT 'free', fingerprint_id INT NULL, job_id INT NULL, updated_at DATETIME NULL, PRIMARY KEY (device_id, slot)");
    $make('fingerprint_devices', 'device_id INT PRIMARY KEY, device_type VARCHAR(20), status VARCHAR(20)');
    $make('users', 'id INT PRIMARY KEY, username VARCHAR(50), role VARCHAR(20), is_active INT, approval_status VARCHAR(20), must_change_password INT, onboarding_step VARCHAR(20)');
    $make('rfid_cards', 'card_id INT PRIMARY KEY, user_id INT, rfid_uid VARCHAR(30), status VARCHAR(20)');
    $make('rfid_scan_log', 'scan_id INT AUTO_INCREMENT PRIMARY KEY, rfid_uid VARCHAR(30), scanned_at DATETIME, device_label VARCHAR(64) NULL');
    $make('door_emergency_cards', 'rfid_uid VARCHAR(10) PRIMARY KEY, card_name VARCHAR(60), device_id INT NULL, reported_at DATETIME');
    $make('fingerprints', 'fingerprint_id INT PRIMARY KEY, user_id INT, finger_name VARCHAR(50), enrollment_device_id INT, enrollment_slot INT, template_data LONGBLOB, template_hash VARCHAR(64), status VARCHAR(20), enrolled_at DATETIME');
    $make('fingerprint_enrollment_jobs', 'job_id INT PRIMARY KEY, user_id INT, fingerprint_id INT, finger_name VARCHAR(50), enrollment_device_id INT, assigned_slot INT, status VARCHAR(20), progress INT, finished_at DATETIME NULL');
    $make('direct_fingerprint_import_jobs', 'id INT PRIMARY KEY, user_id INT, enrollment_device_id INT, target_slot INT, status VARCHAR(20), queued_at DATETIME, processing_at DATETIME NULL');
    $make('schedules', 'schedule_id INT PRIMARY KEY, user_id INT, schedule_type VARCHAR(20), schedule_kind VARCHAR(20), schedule_date DATE NULL, time_start TIME, time_end TIME,
        start_date DATE NULL, end_date DATE NULL, repeat_type VARCHAR(30), repeat_day VARCHAR(15) NULL, repeat_days TEXT NULL, status VARCHAR(20)');
    $make('access_overrides', 'override_id INT PRIMARY KEY, user_id INT, approved_by INT NULL, override_start DATETIME, override_end DATETIME');
    $make('staff_work_hours', 'user_id INT, day_of_week TINYINT, time_start TIME, time_end TIME, PRIMARY KEY (user_id, day_of_week)');
    $make('staff_room_access', 'user_id INT PRIMARY KEY');
    $make('door_controller_controls', "device_id INT PRIMARY KEY, schedule_mode VARCHAR(10) DEFAULT 'auto', room_hours_start TIME NULL, room_hours_end TIME NULL, room_hours_enabled TINYINT(1) DEFAULT 1");
    // As in the live database before this change: no staff hours columns yet.
    $make('access_log', "log_id INT PRIMARY KEY AUTO_INCREMENT, user_id INT NULL, card_id INT NULL, fingerprint_id INT NULL, schedule_id INT NULL, override_id INT NULL,
        access_timestamp DATETIME, access_status ENUM('granted','denied'), denial_reason VARCHAR(40) NULL, method_access ENUM('RFID','Fingerprint','Override'), access_type ENUM('IN','OUT') DEFAULT 'IN'");
    $make('door_event_log', 'event_id CHAR(32) NOT NULL PRIMARY KEY, log_id INT NULL, recorded_at DATETIME NOT NULL');

    // 1: staff with work hours, 2: staff on the room hours, 3: faculty with a schedule.
    $pdo->exec("INSERT INTO fingerprint_devices VALUES (1, 'enrollment', 'active')");
    foreach ([[1, 'staff'], [2, 'staff'], [3, 'faculty']] as [$id, $role]) {
        $pdo->exec("INSERT INTO users VALUES ({$id}, 'fixture{$id}', '{$role}', 1, 'approved', 0, 'done')");
        $pdo->exec("INSERT INTO rfid_cards VALUES ({$id}, {$id}, 'AA0000000{$id}', 'active')");
        $pdo->prepare("INSERT INTO fingerprints VALUES (?, ?, 'Left Thumb', 1, ?, ?, ?, 'active', '2026-10-20 09:00:00')")
            ->execute([$id, $id, $id, $template, hash('sha256', $template)]);
        $pdo->exec("INSERT INTO fingerprint_enrollment_jobs VALUES ({$id}, {$id}, {$id}, 'Left Thumb', 1, {$id}, 'completed', 100, '2026-10-20 09:00:00')");
    }
    $pdo->exec("INSERT INTO staff_work_hours VALUES (1, 1, '08:00:00', '17:00:00')"); // Monday
    $pdo->exec('INSERT INTO staff_room_access VALUES (1), (2)');
    $pdo->exec("INSERT INTO door_controller_controls VALUES (1, 'auto', '06:00:00', '21:00:00', 1)");
    $pdo->exec("INSERT INTO schedules (schedule_id, user_id, schedule_type, schedule_kind, schedule_date, time_start, time_end, repeat_type, status) VALUES
        (30, 1, 'single', 'regular', '2026-11-09', '14:00:00', '15:00:00', 'none', 'approved'),
        (31, 3, 'single', 'regular', '2026-11-09', '08:00:00', '12:00:00', 'none', 'approved')");

    $service = new CombinedDoorAccessService($pdo);
    $at = static fn (string $time) => new DateTimeImmutable('2026-11-09 ' . $time, $zone); // a Monday
    $finger = static fn (int $slot, string $direction) => ['method' => 'fingerprint', 'enrollment_device_id' => 1, 'matched_slot' => $slot,
        'template_hash' => hash('sha256', $template), 'direction' => $direction];
    $card = static fn (int $id, string $direction) => ['method' => 'rfid', 'enrollment_device_id' => 1, 'rfid_uid' => 'AA0000000' . $id, 'direction' => $direction];
    $last = static fn () => $pdo->query('SELECT access_log.*, ' . StaffHoursLog::select($pdo) . ' FROM access_log ORDER BY log_id DESC LIMIT 1')->fetch(PDO::FETCH_ASSOC);
    $check = static function (string $what, string $time, string $type, ?string $kind, ?string $window, ?int $scheduleId = null, string $status = 'granted') use ($last): void {
        $row = $last();
        expectHoursLog($row['access_timestamp'] === '2026-11-09 ' . $time && $row['access_type'] === $type && $row['access_status'] === $status
            && $row['hours_kind'] === $kind && $row['hours_window'] === $window
            && ($row['schedule_id'] === null ? null : (int) $row['schedule_id']) === $scheduleId, $what . ' Got ' . json_encode($row));
    };
    $work = '08:00 AM - 05:00 PM';

    // Fingerprint in and out during the work hours.
    $grant = $service->verify($finger(1, 'entry'), $at('09:15:00'));
    expectHoursLog($grant['access_granted'] && $grant['schedule_kind'] === 'work_hours', 'Work hours open the door. Got ' . json_encode($grant));
    expectHoursLog(!array_key_exists('hours_kind', $grant), 'The reply to the door controller is unchanged.');
    $check('A work hours entry keeps its time, IN and hours.', '09:15:00', 'IN', 'work_hours', $work);
    $service->verify($finger(1, 'exit'), $at('10:30:00'));
    $check('Its exit keeps its time, OUT and the same hours.', '10:30:00', 'OUT', 'work_hours', $work);

    // RFID card in and out.
    $service->verify($card(1, 'entry'), $at('11:00:00'));
    $check('A card entry in the work hours.', '11:00:00', 'IN', 'work_hours', $work);
    $service->verify($card(1, 'exit'), $at('11:20:00'));
    $check('A card exit in the work hours.', '11:20:00', 'OUT', 'work_hours', $work);
    $service->verify($card(1, 'exit'), $at('11:25:00'));
    $check('A second exit with no open visit has no hours.', '11:25:00', 'OUT', null, null);

    // A running schedule still comes first and is linked as before.
    $service->verify($finger(1, 'entry'), $at('14:10:00'));
    $check('A schedule is used before the work hours.', '14:10:00', 'IN', null, null, 30);
    $service->verify($finger(1, 'exit'), $at('14:20:00'));
    $check('And its exit is linked to that schedule.', '14:20:00', 'OUT', null, null, 30);

    // Saved by the door while offline, uploaded later: the hours at the time it happened.
    $event = static fn (int $n) => str_pad(dechex($n), 32, '0', STR_PAD_LEFT);
    $offline = ['offline_exit' => true, 'method' => 'fingerprint', 'enrollment_device_id' => 1, 'matched_slot' => 1];
    $service->verify([...$offline, 'direction' => 'entry', 'event_id' => $event(1), 'age_seconds' => 7200], $at('18:00:00'));
    $check('An offline entry in the work hours.', '16:00:00', 'IN', 'work_hours', $work);
    $service->verify([...$offline, 'direction' => 'exit', 'event_id' => $event(2), 'age_seconds' => 3600], $at('18:00:00'));
    $check('An offline exit in the work hours.', '17:00:00', 'OUT', 'work_hours', $work);

    // After the work hours: refused, and logged as denied without hours.
    $denied = $service->verify($finger(1, 'entry'), $at('18:30:00'));
    expectHoursLog(!$denied['access_granted'], 'Work hours are over at 17:00.');
    $check('A refused entry is still logged.', '18:30:00', 'IN', null, null, null, 'denied');

    // Staff room hours and faculty.
    $service->verify($finger(2, 'entry'), $at('19:00:00'));
    $check('An entry in the staff room hours.', '19:00:00', 'IN', 'room_hours', '06:00 AM - 09:00 PM');
    $service->verify($finger(3, 'entry'), $at('09:00:00'));
    $check('Faculty logs are unchanged.', '09:00:00', 'IN', null, null, 31);

    // New hours apply to new logs only.
    $pdo->exec("UPDATE staff_work_hours SET time_end = '22:00:00'");
    $service->verify($finger(1, 'entry'), $at('20:00:00'));
    $check('A new log has the new hours.', '20:00:00', 'IN', 'work_hours', '08:00 AM - 10:00 PM');
    $old = $pdo->query('SELECT hours_end FROM access_log ORDER BY log_id LIMIT 1')->fetchColumn();
    expectHoursLog($old === '17:00:00', 'An old log keeps the hours it was made with. Got ' . $old);

    echo "Staff work hours and room hours are kept on entry, exit, card, fingerprint and offline access logs.\n";
} finally {
    foreach ($tables as $table) $pdo->exec('DROP TEMPORARY TABLE IF EXISTS ' . $table);
}
