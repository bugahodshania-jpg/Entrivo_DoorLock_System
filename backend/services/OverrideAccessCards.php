<?php

require_once __DIR__ . '/../config/connection.php';

/**
 * Override Access Cards: shared cards a Super Admin registers (for example
 * one kept at the department office). The card proves permission; the
 * fingerprint scanned right after it identifies who is entering. Together
 * they open the door at any time, without a schedule, for faculty and staff
 * only. Students, admins and unknown fingers are refused.
 *
 * Each card either accepts any faculty or staff member ("any"), or only the
 * people on its list ("list"). A disabled card is refused.
 *
 * Flow at the door: the card is tapped at the entrance reader, the door asks
 * for a fingerprint within FINGER_WINDOW_SECONDS, and the backend (or the
 * door's saved copy while offline) decides. Granted and refused attempts are
 * logged with method "Override", the card UID and the finger's owner.
 */
final class OverrideAccessCards
{
    public const FINGER_WINDOW_SECONDS = 15;
    public const MODES = ['any', 'list'];
    public const HOLDER_ROLES = ['faculty', 'staff'];
    public const DEFAULT_NAME = 'Override Access Card';
    public const MAX_CARDS = 20;

    /** @var array<string, string>|null upper-case UID => name, per request */
    private static ?array $names = null;

    /** DDL commits implicitly: call outside a transaction. */
    public static function ensureSchema(PDO $pdo): void
    {
        $pdo->exec('CREATE TABLE IF NOT EXISTS override_access_cards (
            card_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            rfid_uid VARCHAR(10) NOT NULL,
            card_name VARCHAR(60) NOT NULL,
            allow_mode ENUM(\'any\',\'list\') NOT NULL DEFAULT \'any\',
            is_active TINYINT(1) NOT NULL DEFAULT 1,
            created_by INT NULL DEFAULT NULL,
            created_at DATETIME NOT NULL,
            updated_by INT NULL DEFAULT NULL,
            updated_at DATETIME NULL DEFAULT NULL,
            UNIQUE KEY uq_override_access_card_uid (rfid_uid)
        )');
        $pdo->exec('CREATE TABLE IF NOT EXISTS override_access_card_users (
            card_id INT NOT NULL,
            user_id INT NOT NULL,
            PRIMARY KEY (card_id, user_id)
        )');
    }

    public static function normalizeUid(mixed $uid): ?string
    {
        if (!is_string($uid)) return null;
        $uid = strtoupper(preg_replace('/\s+/', '', $uid));
        return preg_match('/^[A-F0-9]{10}$/D', $uid) === 1 ? $uid : null;
    }

    /**
     * Every card with its allowed people. Never throws: before the tables
     * exist there are no cards.
     * @return list<array{card_id: int, uid: string, name: string, mode: string, active: bool,
     *     user_ids: list<int>, created_at: ?string, updated_at: ?string}>
     */
    public static function all(PDO $pdo): array
    {
        try {
            $rows = $pdo->query('SELECT card_id, rfid_uid, card_name, allow_mode, is_active, created_at, updated_at
                FROM override_access_cards ORDER BY card_name, card_id')->fetchAll(PDO::FETCH_ASSOC);
            $links = $pdo->query('SELECT card_id, user_id FROM override_access_card_users ORDER BY user_id')->fetchAll(PDO::FETCH_ASSOC);
        } catch (PDOException) {
            return [];
        }
        $users = [];
        foreach ($links as $link) $users[(int) $link['card_id']][] = (int) $link['user_id'];
        return array_map(static fn (array $row) => [
            'card_id' => (int) $row['card_id'],
            'uid' => strtoupper((string) $row['rfid_uid']),
            'name' => (string) $row['card_name'],
            'mode' => in_array($row['allow_mode'], self::MODES, true) ? (string) $row['allow_mode'] : 'list',
            'active' => (int) $row['is_active'] === 1,
            'user_ids' => $users[(int) $row['card_id']] ?? [],
            'created_at' => $row['created_at'] ?? null,
            'updated_at' => $row['updated_at'] ?? null,
        ], $rows);
    }

    /** The card registered with this UID (active or not), or null. */
    public static function find(PDO $pdo, ?string $uid): ?array
    {
        $uid = self::normalizeUid($uid);
        if ($uid === null) return null;
        foreach (self::all($pdo) as $card) {
            if ($card['uid'] === $uid) return $card;
        }
        return null;
    }

    /** Whether the card lets this person in (the role is checked separately). */
    public static function allows(array $card, int $userId): bool
    {
        if (!$card['active']) return false;
        return $card['mode'] === 'any' || in_array($userId, $card['user_ids'], true);
    }

    public static function isHolderRole(?string $role): bool
    {
        return in_array(strtolower(trim((string) $role)), self::HOLDER_ROLES, true);
    }

    /** @return array<string, string> upper-case UID => card name (every card, for the logs). */
    public static function names(PDO $pdo): array
    {
        if (self::$names !== null) return self::$names;
        self::$names = [];
        foreach (self::all($pdo) as $card) self::$names[$card['uid']] = $card['name'];
        return self::$names;
    }

    public static function nameFor(PDO $pdo, ?string $uid): ?string
    {
        $uid = self::normalizeUid($uid);
        return $uid === null ? null : (self::names($pdo)[$uid] ?? null);
    }

    public static function reset(): void
    {
        self::$names = null;
    }

    /**
     * Create (cardId null) or update a card. $userIds is kept only for mode "list".
     * @return int the card id
     */
    public static function save(PDO $pdo, ?int $cardId, string $uid, string $name, string $mode, bool $active, array $userIds, int $actorId): int
    {
        self::ensureSchema($pdo);
        $userIds = $mode === 'list' ? array_values(array_unique(array_map('intval', $userIds))) : [];
        $pdo->beginTransaction();
        try {
            if ($cardId === null) {
                $pdo->prepare('INSERT INTO override_access_cards (rfid_uid, card_name, allow_mode, is_active, created_by, created_at)
                    VALUES (?, ?, ?, ?, ?, NOW())')->execute([$uid, $name, $mode, $active ? 1 : 0, $actorId]);
                $cardId = (int) $pdo->lastInsertId();
            } else {
                $pdo->prepare('UPDATE override_access_cards SET rfid_uid = ?, card_name = ?, allow_mode = ?, is_active = ?,
                    updated_by = ?, updated_at = NOW() WHERE card_id = ?')->execute([$uid, $name, $mode, $active ? 1 : 0, $actorId, $cardId]);
            }
            $pdo->prepare('DELETE FROM override_access_card_users WHERE card_id = ?')->execute([$cardId]);
            $insert = $pdo->prepare('INSERT INTO override_access_card_users (card_id, user_id) VALUES (?, ?)');
            foreach ($userIds as $userId) $insert->execute([$cardId, $userId]);
            $pdo->commit();
        } catch (Throwable $error) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            throw $error;
        }
        self::reset();
        return $cardId;
    }

    public static function delete(PDO $pdo, int $cardId): void
    {
        self::ensureSchema($pdo);
        $pdo->beginTransaction();
        try {
            $pdo->prepare('DELETE FROM override_access_card_users WHERE card_id = ?')->execute([$cardId]);
            $pdo->prepare('DELETE FROM override_access_cards WHERE card_id = ?')->execute([$cardId]);
            $pdo->commit();
        } catch (Throwable $error) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            throw $error;
        }
        self::reset();
    }

    /**
     * Active faculty and staff accounts, for the card's list.
     * @return list<array{id: int, name: string, role: string, identifier: string}>
     */
    public static function holders(PDO $pdo): array
    {
        $rows = $pdo->query("SELECT u.id, u.username, u.role,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', fi.first_name, fi.last_name)), ''),
                    NULLIF(TRIM(CONCAT_WS(' ', st.first_name, st.last_name)), ''), u.username) AS full_name,
                COALESCE(fi.employee_id, st.employee_id, '') AS identifier
            FROM users u
            LEFT JOIN faculty_info fi ON fi.user_id = u.id
            LEFT JOIN staff_info st ON st.user_id = u.id
            WHERE u.role IN ('faculty', 'staff') AND u.is_active = 1
            ORDER BY full_name, u.id")->fetchAll(PDO::FETCH_ASSOC);
        return array_map(static fn (array $row) => [
            'id' => (int) $row['id'],
            'name' => (string) $row['full_name'],
            'role' => (string) $row['role'],
            'identifier' => (string) $row['identifier'],
        ], $rows);
    }
}
