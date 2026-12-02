<?php

require_once __DIR__ . '/../config/connection.php';

/**
 * When the door's scheduling mode (auto / on / off) changed, so each access
 * log can show the mode that was in effect at its time.
 *
 * On first creation the table is filled from the activity log ("Set door
 * scheduling to ..."), so older access logs get their mode too. Before the
 * first recorded change the mode is Auto, the door's default.
 */
final class ScheduleModeHistory
{
    public const DEFAULT_MODE = 'auto';

    /** DDL commits implicitly: call outside a transaction. */
    public static function ensureSchema(PDO $pdo): void
    {
        try {
            $pdo->query('SELECT 1 FROM schedule_mode_history LIMIT 0');
            return;
        } catch (PDOException) {
            // not created yet
        }
        $pdo->exec('CREATE TABLE IF NOT EXISTS schedule_mode_history (
            history_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            device_id INT NOT NULL,
            schedule_mode VARCHAR(10) NOT NULL,
            changed_by INT NULL DEFAULT NULL,
            changed_at DATETIME NOT NULL,
            KEY idx_schedule_mode_history_at (changed_at)
        )');
        self::backfill($pdo);
    }

    public static function record(PDO $pdo, int $deviceId, string $mode, ?int $actorId): void
    {
        self::ensureSchema($pdo);
        $pdo->prepare('INSERT INTO schedule_mode_history (device_id, schedule_mode, changed_by, changed_at) VALUES (?, ?, ?, NOW())')
            ->execute([$deviceId, $mode, $actorId]);
    }

    /** SQL for the mode in effect at {$timestampColumn}; reads the table created by ensureSchema(). */
    public static function modeAtSelect(string $timestampColumn): string
    {
        return "COALESCE((SELECT smh.schedule_mode FROM schedule_mode_history smh
            WHERE smh.changed_at <= {$timestampColumn}
            ORDER BY smh.changed_at DESC, smh.history_id DESC LIMIT 1), '" . self::DEFAULT_MODE . "')";
    }

    private static function backfill(PDO $pdo): void
    {
        try {
            $rows = $pdo->query("SELECT actor_user_id, entity_id, description, created_at FROM activity_transactions
                WHERE status = 'Success' AND description LIKE 'Set door scheduling to %'
                ORDER BY created_at, transaction_id")->fetchAll(PDO::FETCH_ASSOC);
        } catch (PDOException) {
            return; // no activity log yet
        }
        $insert = $pdo->prepare('INSERT INTO schedule_mode_history (device_id, schedule_mode, changed_by, changed_at) VALUES (?, ?, ?, ?)');
        foreach ($rows as $row) {
            $label = strtolower(substr((string) $row['description'], strlen('Set door scheduling to ')));
            $mode = str_starts_with($label, 'auto') ? 'auto'
                : (str_starts_with($label, 'off') ? 'off' : (str_starts_with($label, 'on') ? 'on' : null));
            if ($mode === null) continue;
            $deviceId = (int) ($row['entity_id'] ?? 0);
            $insert->execute([$deviceId > 0 ? $deviceId : 1, $mode, $row['actor_user_id'] !== null ? (int) $row['actor_user_id'] : null, $row['created_at']]);
        }
    }
}
