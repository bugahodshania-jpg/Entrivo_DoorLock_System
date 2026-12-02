<?php

require_once dirname(__DIR__) . '/services/DoorControlService.php';
require_once dirname(__DIR__) . '/services/OverrideAccessCards.php';

function expectOcAdmin(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

function expectOcAdminError(callable $call, int $status, string $message): void
{
    try {
        $call();
    } catch (DoorStatusException $error) {
        expectOcAdmin($error->httpStatus === $status, $message . ' (HTTP ' . $error->httpStatus . ': ' . $error->getMessage() . ')');
        return;
    }
    throw new RuntimeException($message . ' (no error)');
}

$pdo = entrivo_pdo();
putenv('DOOR_EMERGENCY_RFID_UIDS');
$tables = ['users', 'activity_logs', 'activity_transactions', 'rfid_cards', 'door_emergency_cards', 'door_controller_controls',
    'admin_info', 'faculty_info', 'staff_info', 'override_access_cards', 'override_access_card_users'];
try {
    // Connection-local shadow tables: real accounts, cards and logs are never touched.
    $pdo->exec('CREATE TEMPORARY TABLE users (id INT PRIMARY KEY, role VARCHAR(20), is_active INT, password_hash VARCHAR(255), username VARCHAR(60) NULL) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE activity_logs (id INT PRIMARY KEY AUTO_INCREMENT) ENGINE=InnoDB');
    $pdo->exec("CREATE TEMPORARY TABLE activity_transactions (transaction_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        actor_user_id INT UNSIGNED NULL, target_user_id INT UNSIGNED NULL, activity_type VARCHAR(32) NOT NULL, entity_type VARCHAR(64) NULL,
        entity_id VARCHAR(64) NULL, description VARCHAR(512) NOT NULL, status VARCHAR(32) NOT NULL DEFAULT 'Success',
        ip_address VARCHAR(45) NULL, user_agent VARCHAR(512) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB");
    $pdo->exec('CREATE TEMPORARY TABLE rfid_cards (rfid_uid VARCHAR(10) PRIMARY KEY, user_id INT) ENGINE=InnoDB');
    $pdo->exec('CREATE TEMPORARY TABLE door_emergency_cards (rfid_uid VARCHAR(10) NOT NULL PRIMARY KEY, card_name VARCHAR(60) NOT NULL, device_id INT NULL, reported_at DATETIME NOT NULL) ENGINE=InnoDB');
    $pdo->exec("CREATE TEMPORARY TABLE door_controller_controls (device_id INT NOT NULL PRIMARY KEY, schedule_mode VARCHAR(10) NOT NULL DEFAULT 'auto') ENGINE=InnoDB");
    foreach (['admin_info', 'faculty_info', 'staff_info'] as $info) {
        $pdo->exec("CREATE TEMPORARY TABLE {$info} (user_id INT PRIMARY KEY, first_name VARCHAR(50), last_name VARCHAR(50), employee_id VARCHAR(30) NULL) ENGINE=InnoDB");
    }
    $pdo->exec("CREATE TEMPORARY TABLE override_access_cards (card_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, rfid_uid VARCHAR(10) NOT NULL,
        card_name VARCHAR(60) NOT NULL, allow_mode ENUM('any','list') NOT NULL DEFAULT 'any', is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_by INT NULL, created_at DATETIME NOT NULL, updated_by INT NULL, updated_at DATETIME NULL, UNIQUE KEY (rfid_uid)) ENGINE=InnoDB");
    $pdo->exec('CREATE TEMPORARY TABLE override_access_card_users (card_id INT NOT NULL, user_id INT NOT NULL, PRIMARY KEY (card_id, user_id)) ENGINE=InnoDB');

    $hash = password_hash('secret-pass', PASSWORD_DEFAULT);
    $users = $pdo->prepare('INSERT INTO users (id, role, is_active, password_hash, username) VALUES (?, ?, 1, ?, ?)');
    foreach ([[1, 'super_admin'], [2, 'admin'], [3, 'faculty'], [4, 'staff'], [5, 'student']] as [$id, $role]) $users->execute([$id, $role, $hash, "user$id"]);
    $pdo->exec("INSERT INTO faculty_info VALUES (3, 'Fe', 'Cruz', 'EMP-3')");
    $pdo->exec("INSERT INTO staff_info VALUES (4, 'Sam', 'Lim', 'EMP-4')");
    $pdo->exec("INSERT INTO rfid_cards VALUES ('1F00469B7D', 3)");
    $pdo->exec("INSERT INTO door_emergency_cards VALUES ('4300C46DDF', 'Built-in card', 1, NOW())");
    EmergencyCards::reset();
    OverrideAccessCards::reset();

    $service = new DoorControlService($pdo);
    $save = static fn (array $extra) => $service->saveOverrideCard(['actor_id' => 1, 'password' => 'secret-pass', 'action' => 'override_card', ...$extra]);

    // Only a Super Admin views and changes cards, with the right password.
    expectOcAdminError(fn () => $service->overrideCards(['actor_id' => 2]), 403, 'An Admin may not view override cards.');
    expectOcAdminError(fn () => $service->saveOverrideCard(['actor_id' => 2, 'password' => 'secret-pass', 'action' => 'override_card',
        'uid' => 'AC0000BEEF', 'mode' => 'any']), 403, 'An Admin may not register override cards.');
    expectOcAdminError(fn () => $save(['password' => 'wrong', 'uid' => 'AC0000BEEF', 'mode' => 'any']), 422, 'A wrong password is refused.');

    $view = $service->overrideCards(['actor_id' => 1]);
    expectOcAdmin($view['cards'] === [] && array_column($view['holders'], 'id') === [3, 4], 'Holders are active faculty and staff only. Got ' . json_encode($view['holders']));

    // Personal and emergency cards can never be override cards; bad input is refused.
    expectOcAdminError(fn () => $save(['uid' => '1F00469B7D', 'mode' => 'any']), 422, 'A personal card is refused.');
    expectOcAdminError(fn () => $save(['uid' => '4300C46DDF', 'mode' => 'any']), 422, 'An emergency card is refused.');
    expectOcAdminError(fn () => $save(['uid' => 'XYZ', 'mode' => 'any']), 422, 'A malformed UID is refused.');
    expectOcAdminError(fn () => $save(['uid' => 'AC0000BEEF', 'mode' => 'list', 'user_ids' => []]), 422, 'A list card needs people.');
    expectOcAdminError(fn () => $save(['uid' => 'AC0000BEEF', 'mode' => 'list', 'user_ids' => [5]]), 422, 'Students are never on a card.');

    $created = $save(['uid' => 'ac 0000 beef', 'name' => 'Dean Office Card', 'mode' => 'list', 'user_ids' => [4, 3]]);
    $cardRow = $created['cards'][0] ?? null;
    expectOcAdmin($cardRow && $cardRow['uid'] === 'AC0000BEEF' && $cardRow['mode'] === 'list' && $cardRow['active'] && $cardRow['user_ids'] === [3, 4],
        'The card is registered with its list. Got ' . json_encode($created['cards']));
    expectOcAdminError(fn () => $save(['uid' => 'AC0000BEEF', 'mode' => 'any']), 422, 'The same UID is not registered twice.');

    $updated = $save(['card_id' => $cardRow['card_id'], 'uid' => 'AC0000BEEF', 'name' => 'Dean Office Card', 'mode' => 'any', 'active' => false]);
    expectOcAdmin($updated['cards'][0]['mode'] === 'any' && !$updated['cards'][0]['active'] && $updated['cards'][0]['user_ids'] === [],
        'The card is updated and disabled. Got ' . json_encode($updated['cards']));
    expectOcAdmin((int) $pdo->query("SELECT COUNT(*) FROM activity_transactions WHERE entity_type = 'door' AND status = 'Success'")->fetchColumn() === 2, 'Each change is logged.');

    $deleted = $service->deleteOverrideCard(['actor_id' => 1, 'password' => 'secret-pass', 'action' => 'override_card_delete', 'card_id' => $cardRow['card_id']]);
    expectOcAdmin($deleted['cards'] === [] && (int) $pdo->query('SELECT COUNT(*) FROM override_access_card_users')->fetchColumn() === 0, 'The card is removed.');

    echo "PASS: only a Super Admin (with their password) registers, edits, disables and removes override access cards; personal and emergency cards, malformed UIDs, students and empty lists are refused; changes are logged.\n";
} finally {
    if ($pdo->inTransaction()) $pdo->rollBack();
    foreach ($tables as $table) $pdo->exec('DROP TEMPORARY TABLE IF EXISTS ' . $table);
    EmergencyCards::reset();
    OverrideAccessCards::reset();
}
