<?php

require_once __DIR__ . '/../config/connection.php';
require_once __DIR__ . '/ActivityLogService.php';

/**
 * Super Admin: switch an account between Faculty and Staff.
 *
 * faculty_info and staff_info have the same columns, so the profile row moves
 * as is (employee ID, name, contact, department, position, address, photo).
 * Everything keyed by users.id stays: schedules, fingerprints, RFID cards,
 * access logs, password and sign-in state. Staff room hours and work hours
 * are staff-only, so they are removed when a staff member becomes faculty.
 */
final class UserRoleChangeService
{
    public const ROLES = ['faculty' => 'faculty_info', 'staff' => 'staff_info'];
    private const PROFILE_COLUMNS = [
        'user_id', 'employee_id', 'first_name', 'middle_name', 'last_name', 'extension_name', 'sex',
        'date_of_birth', 'age', 'contact_number', 'office_department', 'work_position', 'province',
        'city_municipality', 'barangay', 'street_address', 'users_photo',
    ];

    public function __construct(private PDO $pdo)
    {
    }

    /** @return array{user_id: int, from: string, to: string, name: string} */
    public function change(int $userId, string $newRole, int $actorId, string $password): array
    {
        $this->requireSuperAdmin($actorId, $password);
        if (!isset(self::ROLES[$newRole])) {
            throw new InvalidArgumentException('Choose Faculty or Staff as the new role.');
        }
        $query = $this->pdo->prepare('SELECT id, role FROM users WHERE id = ? LIMIT 1');
        $query->execute([$userId]);
        $user = $query->fetch(PDO::FETCH_ASSOC);
        if (!$user) {
            throw new InvalidArgumentException('That user was not found.');
        }
        $oldRole = (string) $user['role'];
        if (!isset(self::ROLES[$oldRole])) {
            throw new InvalidArgumentException('Only Faculty and Staff accounts can be switched between Faculty and Staff.');
        }
        if ($oldRole === $newRole) {
            throw new InvalidArgumentException('This account is already ' . ucfirst($newRole) . '.');
        }

        $from = self::ROLES[$oldRole];
        $to = self::ROLES[$newRole];
        $columns = implode(', ', self::PROFILE_COLUMNS);

        if ($oldRole === 'staff') {
            // DDL commits implicitly: create the table before the transaction.
            require_once __DIR__ . '/StaffRoomAccess.php';
            StaffRoomAccess::ensureSchema($this->pdo);
        }

        $this->pdo->beginTransaction();
        try {
            $profile = $this->pdo->prepare("SELECT {$columns} FROM {$from} WHERE user_id = ? LIMIT 1 FOR UPDATE");
            $profile->execute([$userId]);
            $row = $profile->fetch(PDO::FETCH_ASSOC);
            if (!$row) {
                throw new InvalidArgumentException('This account has no ' . ucfirst($oldRole) . ' profile to move.');
            }
            $taken = $this->pdo->prepare("SELECT user_id FROM {$to} WHERE employee_id = ? AND user_id <> ? LIMIT 1");
            $taken->execute([$row['employee_id'], $userId]);
            if ($taken->fetchColumn()) {
                throw new InvalidArgumentException('Another ' . ucfirst($newRole) . ' account already uses employee ID ' . $row['employee_id'] . '.');
            }
            // A leftover row for this user in the target table would block the move.
            $this->pdo->prepare("DELETE FROM {$to} WHERE user_id = ?")->execute([$userId]);
            $placeholders = implode(', ', array_fill(0, count(self::PROFILE_COLUMNS), '?'));
            $this->pdo->prepare("INSERT INTO {$to} ({$columns}) VALUES ({$placeholders})")
                ->execute(array_map(static fn (string $column) => $row[$column], self::PROFILE_COLUMNS));
            $this->pdo->prepare("DELETE FROM {$from} WHERE user_id = ?")->execute([$userId]);
            $this->pdo->prepare('UPDATE users SET role = ? WHERE id = ?')->execute([$newRole, $userId]);
            if ($oldRole === 'staff') {
                $this->pdo->prepare('DELETE FROM staff_room_access WHERE user_id = ?')->execute([$userId]);
                require_once __DIR__ . '/StaffWorkHours.php';
                StaffWorkHours::clear($this->pdo, $userId);
            }
            $this->pdo->commit();
        } catch (Throwable $error) {
            if ($this->pdo->inTransaction()) $this->pdo->rollBack();
            throw $error;
        }

        $name = trim(preg_replace('/\s+/', ' ', implode(' ', array_filter([
            $row['first_name'], $row['middle_name'], $row['last_name'], $row['extension_name'],
        ]))));
        $name = $name !== '' ? $name : 'user #' . $userId;
        (new ActivityLogService($this->pdo))->record($actorId, 'Update',
            'Changed the role of ' . $name . ' from ' . ucfirst($oldRole) . ' to ' . ucfirst($newRole) . '.',
            'Success', $userId, 'user', (string) $userId);
        return ['user_id' => $userId, 'from' => $oldRole, 'to' => $newRole, 'name' => $name];
    }

    private function requireSuperAdmin(int $actorId, string $password): void
    {
        if ($actorId < 1 || $password === '') {
            throw new InvalidArgumentException('Sign in again and enter your security password.');
        }
        $query = $this->pdo->prepare('SELECT id, role, is_active, password_hash FROM users WHERE id = ? LIMIT 1');
        $query->execute([$actorId]);
        $actor = $query->fetch(PDO::FETCH_ASSOC);
        if (!$actor || (int) $actor['is_active'] !== 1 || $actor['role'] !== 'super_admin') {
            throw new InvalidArgumentException('Only a Super Admin can change a user role.');
        }
        if (!password_verify($password, (string) $actor['password_hash'])) {
            (new ActivityLogService($this->pdo))->record($actorId, 'Update',
                'Refused an attempt to change a user role: incorrect security password.', 'Failed', null, 'user', null);
            throw new InvalidArgumentException('The security password is incorrect.');
        }
    }
}
