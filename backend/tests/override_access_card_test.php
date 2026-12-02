<?php

require_once dirname(__DIR__) . '/services/CombinedDoorAccessService.php';
require_once dirname(__DIR__) . '/services/DoorAccessCacheService.php';
require_once dirname(__DIR__) . '/services/AccessEventType.php';
require_once dirname(__DIR__) . '/services/OverrideAccessCards.php';

function expectOverrideCard(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

$pdo = entrivo_pdo();
// The fixture cards must not be configured emergency cards.
putenv('DOOR_EMERGENCY_RFID_UIDS');
$tables = ['direct_fingerprint_import_jobs', 'rfid_scan_log', 'door_emergency_cards', 'fingerprint_devices', 'users', 'rfid_cards',
    'fingerprints', 'fingerprint_enrollment_jobs', 'schedules', 'access_overrides', 'access_log', 'fingerprint_sensor_slots',
    'admin_schedule_required', 'door_event_log', 'staff_work_hours', 'override_access_cards', 'override_access_card_users'];
$template = str_repeat("\x44\x45", 256);
$hash = hash('sha256', $template);
$card = 'AC0000BEEF';
try {
    // Connection-local shadow tables: real accounts, cards, fingerprints and logs are never touched.
    $pdo->exec('CREATE TEMPORARY TABLE admin_schedule_required (user_id INT NOT NULL PRIMARY KEY, set_by INT NULL, set_at DATETIME NOT NULL) ENGINE=InnoDB');
    $pdo->exec("CREATE TEMPORARY TABLE fingerprint_sensor_slots (device_id INT NOT NULL, slot INT NOT NULL, state VARCHAR(20) NOT NULL DEFAULT 'free',
        fingerprint_id INT NULL, job_id INT NULL, updated_at DATETIME NULL, PRIMARY KEY (device_id, slot)) ENGINE=InnoDB");
    $pdo->exec('CREATE TEMPORARY TABLE fingerprint_devices (device_id INT PRIMARY KEY,device_type VARCHAR(20),status VARCHAR(20)) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE users (id INT PRIMARY KEY,username VARCHAR(50),role VARCHAR(20),is_active INT,approval_status VARCHAR(20),must_change_password INT,onboarding_step VARCHAR(20)) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE rfid_cards (card_id INT PRIMARY KEY,user_id INT NULL,rfid_uid VARCHAR(30),status VARCHAR(20)) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE rfid_scan_log (scan_id INT AUTO_INCREMENT PRIMARY KEY,rfid_uid VARCHAR(30) NOT NULL,scanned_at DATETIME NOT NULL,device_label VARCHAR(64) NULL) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE door_emergency_cards (rfid_uid VARCHAR(10) NOT NULL PRIMARY KEY, card_name VARCHAR(60) NOT NULL, device_id INT NULL, reported_at DATETIME NOT NULL) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE fingerprints (fingerprint_id INT PRIMARY KEY,user_id INT,finger_name VARCHAR(50),enrollment_device_id INT,enrollment_slot INT,template_data LONGBLOB,template_hash VARCHAR(64),status VARCHAR(20),enrolled_at DATETIME) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE fingerprint_enrollment_jobs (job_id INT PRIMARY KEY,user_id INT,fingerprint_id INT,finger_name VARCHAR(50),enrollment_device_id INT,assigned_slot INT,status VARCHAR(20),progress INT,finished_at DATETIME NULL) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE direct_fingerprint_import_jobs (id INT PRIMARY KEY,user_id INT,enrollment_device_id INT,target_slot INT,status VARCHAR(20),queued_at DATETIME,processing_at DATETIME NULL) ENGINE=InnoDB');
    $pdo->exec("CREATE TEMPORARY TABLE schedules (
        schedule_id INT PRIMARY KEY, user_id INT, schedule_type VARCHAR(20), schedule_kind VARCHAR(20),
        schedule_date DATE NULL, time_start TIME, time_end TIME, start_date DATE NULL, end_date DATE NULL,
        repeat_type VARCHAR(30), repeat_day VARCHAR(15) NULL, repeat_days TEXT NULL,
        grace_period_minutes INT DEFAULT 15, status VARCHAR(20), overridden_by_schedule_id INT NULL
    ) ENGINE=InnoDB");
    $pdo->exec('CREATE TEMPORARY TABLE access_overrides (override_id INT PRIMARY KEY, user_id INT, approved_by INT NULL, override_start DATETIME, override_end DATETIME) ENGINE=InnoDB');
    $pdo->exec("CREATE TEMPORARY TABLE access_log (
        log_id INT PRIMARY KEY AUTO_INCREMENT,user_id INT NULL,card_id INT NULL,rfid_uid VARCHAR(10) NULL,fingerprint_id INT NULL,
        schedule_id INT NULL,override_id INT NULL,access_timestamp DATETIME,
        access_status ENUM('granted','denied'),
        denial_reason ENUM('not_registered','invalid_rfid','invalid_fingerprint','no_schedule','expired_schedule','schedule_not_started','unauthorized','offline') NULL,
        method_access ENUM('RFID','Fingerprint','Override'),access_type ENUM('IN','OUT') NOT NULL DEFAULT 'IN',
        offline_synced_at DATETIME NULL
    ) ENGINE=InnoDB");
    $pdo->exec('CREATE TEMPORARY TABLE door_event_log (event_id CHAR(32) NOT NULL PRIMARY KEY, log_id INT NULL, recorded_at DATETIME NOT NULL) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE staff_work_hours (user_id INT NOT NULL, day_of_week TINYINT NOT NULL, time_start TIME NOT NULL, time_end TIME NOT NULL,
        updated_by INT NULL, updated_at DATETIME NOT NULL, PRIMARY KEY (user_id, day_of_week)) ENGINE=InnoDB');
    $pdo->exec("CREATE TEMPORARY TABLE override_access_cards (card_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, rfid_uid VARCHAR(10) NOT NULL,
        card_name VARCHAR(60) NOT NULL, allow_mode ENUM('any','list') NOT NULL DEFAULT 'any', is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_by INT NULL, created_at DATETIME NOT NULL, updated_by INT NULL, updated_at DATETIME NULL, UNIQUE KEY (rfid_uid)) ENGINE=InnoDB");
    $pdo->exec('CREATE TEMPORARY TABLE override_access_card_users (card_id INT NOT NULL, user_id INT NOT NULL, PRIMARY KEY (card_id, user_id)) ENGINE=InnoDB');

    $pdo->exec("INSERT INTO fingerprint_devices VALUES (1,'enrollment','active')");
    // User id = sensor slot = fingerprint id. Nobody has a schedule at all.
    $roles = ['student' => 1, 'faculty' => 2, 'staff' => 3, 'admin' => 4, 'super_admin' => 5];
    foreach ($roles as $role => $id) {
        $pdo->prepare("INSERT INTO users VALUES (?,?,?,1,'approved',0,'done')")->execute([$id, "user$id", $role]);
        $pdo->prepare("INSERT INTO fingerprints VALUES (?,?,'Right Thumb',1,?,?,?,'active','2026-11-09 07:00:00')")->execute([$id, $id, $id, $template, $hash]);
        $pdo->prepare("INSERT INTO fingerprint_enrollment_jobs VALUES (?,?,?,'Right Thumb',1,?,'completed',100,'2026-11-09 07:00:00')")->execute([$id, $id, $id, $id]);
    }
    $pdo->prepare("INSERT INTO override_access_cards (rfid_uid, card_name, allow_mode, is_active, created_at) VALUES (?, 'Dean Office Card', 'any', 1, NOW())")->execute([$card]);
    OverrideAccessCards::reset();

    $service = new CombinedDoorAccessService($pdo);
    $at = static fn (string $time) => new DateTimeImmutable("2026-11-09 $time", new DateTimeZone('Asia/Manila'));
    $tap = static fn (string $direction) => ['method' => 'rfid', 'enrollment_device_id' => 1, 'rfid_uid' => $card, 'direction' => $direction];
    $finger = static fn (int $id, array $extra = []) => ['method' => 'fingerprint', 'enrollment_device_id' => 1,
        'matched_slot' => $id, 'template_hash' => $hash, 'direction' => 'entry', 'override_card_uid' => $card, ...$extra];
    $verify = static function (array $input, string $time = '21:00:00') use ($pdo, $service, $at): array {
        $pdo->exec('SET timestamp=' . $at($time)->getTimestamp());
        $decision = $service->verify($input, $at($time));
        expectOverrideCard(!$pdo->inTransaction(), 'Door verification must release its transaction.');
        return $decision;
    };
    $logCount = static fn () => (int) $pdo->query('SELECT COUNT(*) FROM access_log')->fetchColumn();
    $lastLog = static fn () => $pdo->query('SELECT * FROM access_log ORDER BY log_id DESC LIMIT 1')->fetch(PDO::FETCH_ASSOC);

    // The tap at the entrance asks for a fingerprint, and is not logged by itself.
    $before = $logCount();
    $asked = $verify($tap('entry'));
    expectOverrideCard(!$asked['access_granted'] && $asked['reason'] === 'fingerprint_required' && $asked['override_card'] === true
        && $asked['fingerprint_window_seconds'] === OverrideAccessCards::FINGER_WINDOW_SECONDS && $asked['card_name'] === 'Dean Office Card',
        'The override card asks for a fingerprint. Got ' . json_encode($asked));
    expectOverrideCard($logCount() === $before, 'The card tap alone is not an access log entry.');
    // At the exit reader it is any card: the person leaves.
    expectOverrideCard($verify($tap('exit'))['access_granted'], 'Any card at the exit reader lets a person out.');

    // Faculty and staff: card + finger, at any time, without a schedule.
    foreach (['faculty', 'staff'] as $role) {
        $in = $verify($finger($roles[$role]));
        expectOverrideCard($in['access_granted'] && $in['schedule_kind'] === 'override_card' && (int) $in['user_id'] === $roles[$role],
            "A $role finger after the card opens the door. Got " . json_encode($in));
        $log = $lastLog();
        expectOverrideCard($log['method_access'] === 'Override' && $log['rfid_uid'] === $card && (int) $log['user_id'] === $roles[$role]
            && $log['access_status'] === 'granted' && $log['access_type'] === 'IN' && $log['schedule_id'] === null,
            "The $role entry is logged as Override with the card UID and the person. Got " . json_encode($log));
        $row = $log + ['user_role' => $role];
        expectOverrideCard(AccessEventType::classify($row) === 'override_card', 'The live status labels it as the Override Access Card.');
        // Without the card the same finger has no schedule.
        $plain = $verify(['method' => 'fingerprint', 'enrollment_device_id' => 1, 'matched_slot' => $roles[$role], 'template_hash' => $hash, 'direction' => 'entry']);
        // (They are inside now, so the door only lets them out: exit only, never an entry.)
        expectOverrideCard(!$plain['access_granted'] || !empty($plain['exit_only']), "Without the card a $role still needs a schedule. Got " . json_encode($plain));
    }

    // Students and administrators are refused, and the refusal is logged.
    foreach (['student', 'admin', 'super_admin'] as $role) {
        $refused = $verify($finger($roles[$role]));
        expectOverrideCard(!$refused['access_granted'] && $refused['reason'] === 'override_not_allowed',
            "A $role may not use the override card. Got " . json_encode($refused));
        $log = $lastLog();
        expectOverrideCard($log['method_access'] === 'Override' && $log['access_status'] === 'denied' && $log['denial_reason'] === 'unauthorized'
            && (int) $log['user_id'] === $roles[$role], "The refused $role attempt is logged. Got " . json_encode($log));
    }

    // A card for listed people only.
    $pdo->exec("UPDATE override_access_cards SET allow_mode = 'list'");
    $pdo->exec('INSERT INTO override_access_card_users (card_id, user_id) SELECT card_id, ' . $roles['staff'] . ' FROM override_access_cards');
    OverrideAccessCards::reset();
    expectOverrideCard($verify($finger($roles['staff']))['access_granted'], 'A listed staff member enters.');
    $notListed = $verify($finger($roles['faculty']));
    expectOverrideCard(!$notListed['access_granted'] && $notListed['reason'] === 'override_not_allowed', 'Faculty not on the list are refused.');

    // A disabled card is refused at the tap and with a finger.
    $pdo->exec('UPDATE override_access_cards SET is_active = 0');
    OverrideAccessCards::reset();
    $disabledTap = $verify($tap('entry'));
    expectOverrideCard(!$disabledTap['access_granted'] && $disabledTap['reason'] === 'override_card_disabled', 'A disabled card is refused at the tap.');
    expectOverrideCard($lastLog()['method_access'] === 'RFID' && $lastLog()['rfid_uid'] === $card && $lastLog()['access_status'] === 'denied',
        'The disabled card tap is logged by its UID.');
    expectOverrideCard($verify($finger($roles['staff']))['reason'] === 'override_card_disabled', 'A disabled card never opens the door.');
    $pdo->exec('UPDATE override_access_cards SET is_active = 1');
    OverrideAccessCards::reset();

    // No usable fingerprint after the tap: the failure is logged by the card UID.
    foreach (['timeout' => 'unauthorized', 'not_recognized' => 'not_registered'] as $why => $reason) {
        $failed = $verify(['method' => 'fingerprint', 'enrollment_device_id' => 1, 'override_card_uid' => $card,
            'override_failure' => $why, 'direction' => 'entry']);
        expectOverrideCard(!$failed['access_granted'], "A $why is never granted.");
        $log = $lastLog();
        expectOverrideCard($log['method_access'] === 'Override' && $log['rfid_uid'] === $card && $log['user_id'] === null
            && $log['denial_reason'] === $reason, "The $why is logged. Got " . json_encode($log));
    }
    // An override card UID with an exit fingerprint is malformed.
    $bad = $verify($finger($roles['staff'], ['direction' => 'exit']));
    expectOverrideCard(!$bad['access_granted'] && $bad['reason'] === 'invalid_request', 'An override card is entry only.');

    // Offline: the door let card + finger in from its saved copy; uploaded later as Override.
    $event = str_repeat('ab', 16);
    $offline = ['offline_exit' => true, 'method' => 'fingerprint', 'enrollment_device_id' => 1, 'matched_slot' => $roles['staff'],
        'override_card_uid' => $card, 'direction' => 'entry', 'event_id' => $event, 'age_seconds' => 60];
    $recorded = $verify($offline);
    $log = $lastLog();
    expectOverrideCard($recorded['recorded'] && $log['method_access'] === 'Override' && $log['rfid_uid'] === $card
        && (int) $log['user_id'] === $roles['staff'] && $log['access_type'] === 'IN' && $log['offline_synced_at'] !== null,
        'An offline override card entry is logged as Override. Got ' . json_encode($log));
    expectOverrideCard(!$verify($offline)['recorded'], 'A retried upload is logged once.');

    // The door's saved copy lists the card: one record per listed person, or one for any faculty / staff.
    $slotOwner = static fn (int $deviceId, int $slot): ?array => isset(array_flip($roles)[$slot])
        ? ['user_id' => $slot, 'role' => array_flip($roles)[$slot]] : null;
    $typeThree = static function (string $bytes): array {
        $header = unpack('a4magic/vformat/vheader/Vversion/Vgenerated/Vfrom/Vuntil/vpeople/vcredentials/vwindows', $bytes);
        $records = [];
        for ($i = 0; $i < $header['credentials']; $i++) {
            $record = substr($bytes, 40 + ($header['people'] + $i) * 12, 12);
            if (ord($record[0]) === DoorAccessCacheService::TYPE_OVERRIDE_CARD) {
                $records[] = ['flags' => ord($record[1]), 'uid' => strtoupper(bin2hex(substr($record, 4, 5))), 'person' => unpack('v', substr($record, 10, 2))[1]];
            }
        }
        return $records;
    };
    $copy = (new DoorAccessCacheService($pdo, $slotOwner))->build(1, $at('09:00:00'));
    $listed = $typeThree($copy['bytes']);
    expectOverrideCard(count($listed) === 1 && $listed[0]['uid'] === $card && $listed[0]['flags'] === 0,
        'A list card names each listed person. Got ' . json_encode($listed));
    $pdo->exec("UPDATE override_access_cards SET allow_mode = 'any'");
    OverrideAccessCards::reset();
    $any = $typeThree((new DoorAccessCacheService($pdo, $slotOwner))->build(1, $at('09:00:00'))['bytes']);
    expectOverrideCard(count($any) === 1 && $any[0]['flags'] === DoorAccessCacheService::FLAG_ANY_HOLDER, 'An any-holder card is one record.');
    $pdo->exec('UPDATE override_access_cards SET is_active = 0');
    OverrideAccessCards::reset();
    expectOverrideCard($typeThree((new DoorAccessCacheService($pdo, $slotOwner))->build(1, $at('09:00:00'))['bytes']) === [],
        'A disabled card is not in the saved copy.');

    echo "PASS: Override Access Cards: the tap asks for a fingerprint; faculty and staff the card allows enter at any time without a schedule; students, admins, unlisted people and disabled cards are refused; timeouts and unrecognized fingers are logged; offline entries upload as Override; the saved copy lists active cards.\n";
} finally {
    if ($pdo->inTransaction()) $pdo->rollBack();
    $pdo->exec('SET timestamp=0');
    foreach ($tables as $table) $pdo->exec('DROP TEMPORARY TABLE IF EXISTS ' . $table);
    OverrideAccessCards::reset();
}
