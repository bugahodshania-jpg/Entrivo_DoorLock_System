<?php

require_once __DIR__ . '/../config/connection.php';
require_once __DIR__ . '/ScheduleStatusService.php';
require_once __DIR__ . '/ScheduleAccessPolicy.php';
require_once __DIR__ . '/DirectFingerprintImportSchema.php';
require_once __DIR__ . '/FingerprintTemplateFormat.php';
require_once __DIR__ . '/FingerprintEnrollmentVerification.php';
require_once __DIR__ . '/DoorEventLog.php';
require_once __DIR__ . '/AccessLogSchema.php';
require_once __DIR__ . '/StaffHoursLog.php';
require_once __DIR__ . '/OverrideAccessCards.php';
require_once __DIR__ . '/../utils/agent_debug_log.php';

/** Online authorization for a sensor that both enrolls and scans its own slots. */
final class DirectFingerprintAccessService
{
    private PDO $pdo;

    public function __construct(?PDO $pdo = null)
    {
        $this->pdo = $pdo ?? entrivo_pdo();
    }

    public function verify(array $input, ?DateTimeImmutable $now = null): array
    {
        return $this->verifyWithPolicy($input, $now, true);
    }

    /** The combined controller must bind the live sensor template to its database backup. */
    public function verifyRegisteredIdentity(array $input, ?DateTimeImmutable $now = null): array
    {
        if (($input['unrecognized'] ?? null) === true) {
            return $this->recordUnrecognized($input, $now);
        }
        if (is_string($input['override_failure'] ?? null)) {
            return $this->recordOverrideFailure($input, $now);
        }
        return $this->verifyWithPolicy($input, $now, false);
    }

    /**
     * An Override Access Card was tapped but no usable fingerprint followed:
     * the time ran out, or the finger was not recognized three times. Nothing
     * is granted; the attempt is logged by the card's UID (method Override).
     */
    private function recordOverrideFailure(array $input, ?DateTimeImmutable $now): array
    {
        $now = ($now ?? new DateTimeImmutable('now', new DateTimeZone('Asia/Manila')))->setTimezone(new DateTimeZone('Asia/Manila'));
        $deviceId = $this->positiveInteger($input['enrollment_device_id'] ?? null);
        $uid = OverrideAccessCards::normalizeUid($input['override_card_uid'] ?? null);
        $why = $input['override_failure'];
        if (!$deviceId || $uid === null || !in_array($why, ['timeout', 'not_recognized'], true)) {
            return $this->decision(false, 'invalid_request', 'A valid device, override card UID and failure (timeout or not_recognized) are required.', [], false);
        }
        AccessLogSchema::ensureRfidUid($this->pdo);
        $name = OverrideAccessCards::nameFor($this->pdo, $uid) ?? OverrideAccessCards::DEFAULT_NAME;
        $decision = $why === 'timeout'
            ? $this->decision(false, 'override_timeout', $name . ': no fingerprint was scanned in time.', ['direction' => 'entry'])
            : $this->decision(false, 'not_registered', $name . ': the fingerprint was not recognized.', ['direction' => 'entry']);
        $decision['override_card_uid'] = $uid;
        $this->recordDecision($decision, $now);
        return $decision;
    }

    /**
     * The door sensor found no stored slot for a scanned finger. Nothing is
     * granted; the attempt is only logged (no user) so the live Access Status
     * modal and the access logs show that an unregistered person tried the door.
     */
    private function recordUnrecognized(array $input, ?DateTimeImmutable $now): array
    {
        $now = ($now ?? new DateTimeImmutable('now', new DateTimeZone('Asia/Manila')))->setTimezone(new DateTimeZone('Asia/Manila'));
        $deviceId = $this->positiveInteger($input['enrollment_device_id'] ?? null);
        $direction = $input['direction'] ?? 'entry';
        if (!$deviceId || !is_string($direction) || !in_array($direction, ['entry', 'exit'], true)) {
            return $this->decision(false, 'invalid_request', 'A valid enrollment device and entry or exit direction are required.', [], false);
        }
        $decision = $this->decision(false, 'not_registered', 'This fingerprint is not registered.', ['direction' => $direction]);
        $this->recordDecision($decision, $now);
        return $decision;
    }

    private function verifyWithPolicy(array $input, ?DateTimeImmutable $now, bool $requireSchedule): array
    {
        $deviceId = $this->positiveInteger($input['enrollment_device_id'] ?? null);
        $slot = $this->positiveInteger($input['matched_slot'] ?? null, 65535);
        $liveTemplateHash = $requireSchedule ? null : ($input['template_hash'] ?? null);
        $validLiveTemplateHash = $requireSchedule || (is_string($liveTemplateHash)
            && preg_match('/^[a-f0-9]{64}$/D', $liveTemplateHash) === 1);
        $now = ($now ?? new DateTimeImmutable('now', new DateTimeZone('Asia/Manila')))->setTimezone(new DateTimeZone('Asia/Manila'));
        $direction = $input['direction'] ?? 'entry';
        $validDirection = is_string($direction) && in_array($direction, ['entry', 'exit'], true);
        // Exit only: the user the controller recorded as unlocking the door.
        $unlockedBy = $direction === 'exit' ? $this->positiveInteger($input['unlocked_by_user_id'] ?? null) : false;
        $unlockedByUserId = $unlockedBy === false ? null : (int) $unlockedBy;
        // Override Access Card entry: the card tapped just before this finger.
        $rawOverride = $input['override_card_uid'] ?? null;
        $overrideCardUid = $rawOverride === null || $rawOverride === '' ? null : OverrideAccessCards::normalizeUid($rawOverride);
        $invalidOverride = $rawOverride !== null && $rawOverride !== '' && ($overrideCardUid === null || $requireSchedule || $direction !== 'entry');
        if ($overrideCardUid !== null) AccessLogSchema::ensureRfidUid($this->pdo);
        $hasRole = (bool) $this->pdo->query("SHOW COLUMNS FROM users LIKE 'role'")->fetch();
        // #region agent log
        agent_debug_log('A', 'DirectFingerprintAccessService.php:verifyWithPolicy', 'Fingerprint verify request received', [
            'deviceId' => $deviceId === false ? null : $deviceId,
            'matched_slot' => $slot === false ? null : $slot,
            'direction' => $direction,
            'requireSchedule' => $requireSchedule,
            'hash_prefix' => is_string($liveTemplateHash) ? substr($liveTemplateHash, 0, 16) : null,
            'hash_valid' => $validLiveTemplateHash,
        ]);
        // #endregion
        // The controller numbers each exit; a later offline upload of the same
        // exit (reply lost) is then not logged twice.
        $eventId = DoorEventLog::validId($input['event_id'] ?? null);
        if ($eventId !== null) DoorEventLog::ensure($this->pdo);
        StaffHoursLog::ensureSchema($this->pdo);
        $this->pdo->beginTransaction();

        try {
            $decision = !$validDirection || $invalidOverride
                ? $this->decision(false, 'invalid_request', $invalidOverride
                    ? 'An override card UID is only valid with an entry fingerprint.' : 'Fingerprint direction must be entry or exit.', [], false)
                : (!$deviceId || !$slot || !$validLiveTemplateHash
                ? $this->decision(false, 'invalid_request', $requireSchedule
                    ? 'A valid enrollment device and matched sensor slot are required.'
                    : 'A valid enrollment device, matched sensor slot, and live template SHA-256 hash are required.', [], false)
                : $this->authorize((int) $deviceId, (int) $slot, $now, $requireSchedule, $liveTemplateHash, $hasRole,
                    // Entry unlocks the door, so it needs a current schedule. A
                    // combined-controller exit only records leaving and arms the
                    // lock on an already-open door, so it is never schedule-gated.
                    $requireSchedule || $direction !== 'exit', $unlockedByUserId, $invalidOverride ? null : $overrideCardUid));
            if ($overrideCardUid !== null && !$invalidOverride) $decision['override_card_uid'] = $overrideCardUid;
            // A locked-door scan by someone still inside after the schedule
            // ended is granted as an exit only (see authorize).
            $decision['direction'] = !empty($decision['exit_only']) ? 'exit' : ($validDirection ? $direction : 'entry');
            if (($decision['access_granted'] ?? false) && $decision['direction'] === 'exit' && !array_key_exists('extended', $decision)) {
                $decision['message'] = 'Registered fingerprint verified. Exit recorded.';
            }
            // #region agent log
            agent_debug_log('B', 'DirectFingerprintAccessService.php:verifyWithPolicy:decision', 'Fingerprint verify decision', [
                'access_granted' => (bool) ($decision['access_granted'] ?? false),
                'reason' => $decision['reason'] ?? null,
                'message' => $decision['message'] ?? null,
                'user_id' => $decision['user_id'] ?? null,
                'fingerprint_id' => $decision['fingerprint_id'] ?? null,
                'matched_slot' => $slot === false ? null : $slot,
            ]);
            // #endregion
            // A grant is returned only after its access log has been persisted.
            $this->recordDecision($decision, $now);
            if ($eventId !== null) DoorEventLog::remember($this->pdo, $eventId, (int) $this->pdo->lastInsertId(), $now);
            $this->pdo->commit();
            return $decision;
        } catch (Throwable $error) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $error;
        }
    }

    private function positiveInteger(mixed $value, int $maximum = PHP_INT_MAX): int|false
    {
        if (!is_int($value) && !is_string($value)) {
            return false;
        }
        return filter_var($value, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => $maximum]]);
    }

    private function authorize(int $deviceId, int $slot, DateTimeImmutable $now, bool $requireSchedule, ?string $liveTemplateHash, bool $hasRole, bool $checkSchedule, ?int $unlockedByUserId = null, ?string $overrideCardUid = null): array
    {
        $device = $this->pdo->prepare('SELECT device_type, status FROM fingerprint_devices WHERE device_id = ? FOR SHARE');
        $device->execute([$deviceId]);
        $registry = $device->fetch(PDO::FETCH_ASSOC);
        if (!$registry || $registry['device_type'] !== 'enrollment' || $registry['status'] !== 'active') {
            return $this->decision(false, 'device_unavailable', 'The enrollment sensor is not registered and active.');
        }

        $lookup = $this->pdo->prepare(
            'SELECT f.*, u.username, u.is_active, u.approval_status, u.must_change_password, u.onboarding_step'
            . ($hasRole ? ', u.role' : '') . '
             FROM fingerprints f INNER JOIN users u ON u.id = f.user_id
             WHERE f.enrollment_device_id = ? AND f.enrollment_slot = ? FOR SHARE'
        );
        $lookup->execute([$deviceId, $slot]);
        $matches = $lookup->fetchAll(PDO::FETCH_ASSOC);
        if (count($matches) !== 1) {
            // #region agent log
            $slotOwners = $this->pdo->prepare('SELECT fingerprint_id,user_id,finger_name,status,enrollment_slot FROM fingerprints WHERE enrollment_device_id=? ORDER BY fingerprint_id DESC LIMIT 20');
            $slotOwners->execute([$deviceId]);
            agent_debug_log('C', 'DirectFingerprintAccessService.php:authorize:slotLookup', 'Slot has no unique active fingerprint mapping', [
                'deviceId' => $deviceId,
                'matched_slot' => $slot,
                'match_count' => count($matches),
                'device_fingerprint_rows' => $slotOwners->fetchAll(PDO::FETCH_ASSOC),
            ]);
            // #endregion
            return $this->decision(false, $matches === [] ? 'not_registered' : 'ambiguous_slot', $matches === []
                ? 'This sensor slot is not linked to a registered fingerprint.'
                : 'This sensor slot has conflicting fingerprint owners. Ask an administrator to correct the enrollment.');
        }

        $fingerprint = $matches[0];
        $identity = [
            'user_id' => (int) $fingerprint['user_id'],
            'fingerprint_id' => (int) $fingerprint['fingerprint_id'],
            'username' => (string) $fingerprint['username'],
            'finger_name' => (string) ($fingerprint['finger_name'] ?? ''),
        ];
        if ((int) $fingerprint['is_active'] !== 1 || $fingerprint['approval_status'] !== 'approved') {
            return $this->decision(false, 'account_inactive', 'This account is inactive or has not been approved.', $identity);
        }
        if ((int) $fingerprint['must_change_password'] !== 0 || $fingerprint['onboarding_step'] !== 'done') {
            return $this->decision(false, 'account_incomplete', 'Complete the account setup before using door access.', $identity);
        }
        $role = $hasRole ? (string) ($fingerprint['role'] ?? '') : null;
        if ($hasRole && !in_array($role, ['faculty', 'staff', 'admin', 'super_admin', 'student'], true)) {
            return $this->decision(false, 'unauthorized', 'This account role has no door access.', $identity);
        }
        if ($fingerprint['status'] !== 'active' || !$this->validTemplate($fingerprint)) {
            return $this->decision(false, 'invalid_fingerprint', 'This fingerprint enrollment is inactive or its stored template is invalid.', $identity);
        }
        // The R307S may rewrite a stored template after each successful match
        // (self-learning), so the live slot bytes stop equalling the backup
        // taken at enrollment even though the right finger matched. A hash
        // difference is therefore logged, not refused. Identity still rests on
        // the sensor match to a slot that maps to exactly one active, confirmed
        // enrollment (checked above and below), and entry still needs a current
        // approved schedule.
        if (!$requireSchedule && !hash_equals(strtolower(trim((string) $fingerprint['template_hash'])), $liveTemplateHash)) {
            // #region agent log
            agent_debug_log('D', 'DirectFingerprintAccessService.php:authorize:hash', 'Live template hash differs from the enrollment backup (allowed)', [
                'fingerprint_id' => (int) $fingerprint['fingerprint_id'],
                'slot' => $slot,
                'db_hash_prefix' => substr(strtolower(trim((string) $fingerprint['template_hash'])), 0, 16),
                'live_hash_prefix' => is_string($liveTemplateHash) ? substr($liveTemplateHash, 0, 16) : null,
            ]);
            // #endregion
        }
        if (DirectFingerprintImportSchema::hasActiveForUserOrSlot($this->pdo, $identity['user_id'], $deviceId, $slot)) {
            return $this->decision(false, 'import_in_progress', 'A database backup is being restored for this fingerprint. Wait for Sensor A to confirm the import before trying door access.', $identity);
        }
        if (!$this->confirmedEnrollment($fingerprint, $deviceId, $slot)) {
            // #region agent log
            agent_debug_log('E', 'DirectFingerprintAccessService.php:authorize:confirmedEnrollment', 'confirmedEnrollment returned false', [
                'fingerprint_id' => (int) $fingerprint['fingerprint_id'],
                'user_id' => (int) $fingerprint['user_id'],
                'finger_name' => (string) ($fingerprint['finger_name'] ?? ''),
                'deviceId' => $deviceId,
                'slot' => $slot,
                'enrolled_at' => $fingerprint['enrolled_at'] ?? null,
            ]);
            // #endregion
            return $this->decision(false, 'enrollment_incomplete', 'This sensor enrollment is pending, failed, or has not been confirmed by the backend.', $identity);
        }

        if ($overrideCardUid !== null) {
            return $this->overrideCardDecision($overrideCardUid, $identity, $role, $now);
        }

        $policy = new ScheduleAccessPolicy($this->pdo);
        if (!$checkSchedule) {
            // Combined-controller exit (touch, then fingerprint): this scan is
            // what locks the door, so it must be the person who unlocked it.
            // The controller sends that user when it knows them; another
            // registered finger is refused and the door stays unlocked.
            if ($unlockedByUserId !== null && $unlockedByUserId !== $identity['user_id']) {
                return $this->decision(false, 'wrong_user',
                    'Only the person who unlocked the door can lock it with a fingerprint. The door stays unlocked.', $identity);
            }
            // Never schedule-gated, linked to the session, and marked
            // EXTENDED after the schedule end.
            $exit = $policy->exitContext($identity['user_id'], $now);
            return $this->decision(true, 'access_granted', $exit['message'], [...$identity, ...ScheduleAccessPolicy::exitFields($exit)]);
        }

        // Entry by role: faculty/staff need a regular or override schedule,
        // students an approved override only, admins have a permanent override.
        $schedule = $policy->evaluateEntry($identity['user_id'], $role, $now, $deviceId);
        if (!$schedule['granted']) {
            // The fingerprint sensor is inside the room. On the combined
            // controller, a user who entered and has not exited yet (open
            // session) may still LEAVE after the schedule ended, for example
            // when the door was locked with them inside. This is an exit only:
            // it is logged OUT, and without an open session entry stays denied.
            if (!$requireSchedule && $policy->openSession($identity['user_id'], $now) !== null) {
                $exit = $policy->exitContext($identity['user_id'], $now);
                return $this->decision(true, 'access_granted', 'Exit only: ' . $exit['message'],
                    [...$identity, ...ScheduleAccessPolicy::exitFields($exit), 'exit_only' => true]);
            }
            return $this->decision(false, $schedule['reason'], $schedule['message'], $identity);
        }
        return $this->decision(true, 'access_granted', $schedule['message'], [
            ...$identity,
            'schedule_id' => $schedule['schedule_id'],
            'override_id' => $schedule['override_id'],
            'schedule_kind' => $schedule['schedule_kind'],
            // Lets the door controller plan the 15-minute reminder from the schedule end.
            ...ScheduleAccessPolicy::reminderFields($schedule['time_end'] ?? null, $now),
        ]);
    }

    /**
     * Card + fingerprint: the card must be an active Override Access Card,
     * and the finger's owner (already checked as an active, set-up account
     * with a confirmed enrollment) must be faculty or staff that the card
     * allows. No schedule is needed, whatever the scheduling mode.
     */
    private function overrideCardDecision(string $uid, array $identity, ?string $role, DateTimeImmutable $now): array
    {
        $card = OverrideAccessCards::find($this->pdo, $uid);
        $name = $card['name'] ?? OverrideAccessCards::DEFAULT_NAME;
        $identity = [...$identity, 'override_card' => true, 'card_name' => $name];
        if ($card === null || !$card['active']) {
            return $this->decision(false, 'override_card_disabled', $name . ' is not an active override access card.', $identity);
        }
        if (!OverrideAccessCards::isHolderRole($role)) {
            return $this->decision(false, 'override_not_allowed', 'Only faculty and staff can use the override access card.', $identity);
        }
        if (!OverrideAccessCards::allows($card, $identity['user_id'])) {
            return $this->decision(false, 'override_not_allowed', 'This account is not allowed to use ' . $name . '.', $identity);
        }
        return $this->decision(true, 'access_granted', 'Override access granted: ' . $identity['username'] . ' verified with ' . $name . '.', [
            ...$identity,
            'schedule_id' => null,
            'override_id' => null,
            'schedule_kind' => 'override_card',
            ...ScheduleAccessPolicy::reminderFields(null, $now),
        ]);
    }

    /**
     * The account behind a door sensor slot when that slot passes every entry
     * check except the schedule (one active, confirmed enrollment with a valid
     * template, no restore in progress, an active and set-up account with a
     * door role). Read only, nothing is logged. Used for the door's offline
     * schedule copy. @return array{user_id: int, role: ?string}|null
     */
    public function usableSlotOwner(int $deviceId, int $slot): ?array
    {
        $hasRole = (bool) $this->pdo->query("SHOW COLUMNS FROM users LIKE 'role'")->fetch();
        $lookup = $this->pdo->prepare(
            'SELECT f.*, u.is_active, u.approval_status, u.must_change_password, u.onboarding_step'
            . ($hasRole ? ', u.role' : '') . '
             FROM fingerprints f INNER JOIN users u ON u.id = f.user_id
             WHERE f.enrollment_device_id = ? AND f.enrollment_slot = ?'
        );
        $lookup->execute([$deviceId, $slot]);
        $matches = $lookup->fetchAll(PDO::FETCH_ASSOC);
        if (count($matches) !== 1) return null;
        $fingerprint = $matches[0];
        $role = $hasRole ? (string) ($fingerprint['role'] ?? '') : null;
        if ((int) $fingerprint['is_active'] !== 1 || $fingerprint['approval_status'] !== 'approved'
            || (int) $fingerprint['must_change_password'] !== 0 || $fingerprint['onboarding_step'] !== 'done'
            || ($hasRole && !in_array($role, ['faculty', 'staff', 'admin', 'super_admin', 'student'], true))
            || $fingerprint['status'] !== 'active' || !$this->validTemplate($fingerprint)
            || DirectFingerprintImportSchema::hasActiveForUserOrSlot($this->pdo, (int) $fingerprint['user_id'], $deviceId, $slot)
            || !$this->confirmedEnrollment($fingerprint, $deviceId, $slot)) {
            return null;
        }
        return ['user_id' => (int) $fingerprint['user_id'], 'role' => $role];
    }

    private function validTemplate(array $fingerprint): bool
    {
        return FingerprintTemplateFormat::verifiedBinary(
            $fingerprint['template_data'] ?? null,
            $fingerprint['template_hash'] ?? null
        ) !== null;
    }

    private function confirmedEnrollment(array $fingerprint, int $deviceId, int $slot): bool
    {
        $jobs = $this->pdo->prepare(
            "SELECT * FROM fingerprint_enrollment_jobs
             WHERE (enrollment_device_id = :device_id AND assigned_slot = :slot)
                OR (user_id = :user_id AND status IN ('waiting', 'processing'))
             ORDER BY job_id DESC FOR SHARE"
        );
        $jobs->execute(['device_id' => $deviceId, 'slot' => $slot, 'user_id' => (int) $fingerprint['user_id']]);
        $latest = null;
        $openJobId = null;
        foreach ($jobs->fetchAll(PDO::FETCH_ASSOC) as $job) {
            if (in_array($job['status'], ['waiting', 'processing'], true)) {
                $openJobId = (int) ($job['job_id'] ?? 0);
                // #region agent log
                agent_debug_log('E', 'DirectFingerprintAccessService.php:confirmedEnrollment', 'Blocked by open enrollment job', [
                    'open_job_id' => $openJobId,
                    'open_status' => $job['status'] ?? null,
                    'slot' => $slot,
                ]);
                // #endregion
                return false;
            }
            $latest ??= $job;
        }

        if ($latest === null || $latest['status'] !== 'completed' || (int) $latest['progress'] !== 100
            || (int) $latest['user_id'] !== (int) $fingerprint['user_id']
            || (string) $latest['finger_name'] !== (string) $fingerprint['finger_name']
            || (!empty($latest['fingerprint_id']) && (int) $latest['fingerprint_id'] !== (int) $fingerprint['fingerprint_id'])
            || empty($fingerprint['enrolled_at']) || empty($latest['finished_at'])
            || (string) $latest['finished_at'] < (string) $fingerprint['enrolled_at']) {
            // #region agent log
            agent_debug_log('E', 'DirectFingerprintAccessService.php:confirmedEnrollment', 'Latest job failed completion checks', [
                'latest_job_id' => isset($latest['job_id']) ? (int) $latest['job_id'] : null,
                'latest_status' => $latest['status'] ?? null,
                'latest_progress' => isset($latest['progress']) ? (int) $latest['progress'] : null,
                'latest_user_id' => isset($latest['user_id']) ? (int) $latest['user_id'] : null,
                'latest_finger' => $latest['finger_name'] ?? null,
                'latest_fingerprint_id' => isset($latest['fingerprint_id']) ? (int) $latest['fingerprint_id'] : null,
                'latest_finished_at' => $latest['finished_at'] ?? null,
                'fp_user_id' => (int) $fingerprint['user_id'],
                'fp_finger' => (string) ($fingerprint['finger_name'] ?? ''),
                'fp_id' => (int) $fingerprint['fingerprint_id'],
                'fp_enrolled_at' => $fingerprint['enrolled_at'] ?? null,
                'finished_before_enrolled' => isset($latest['finished_at'], $fingerprint['enrolled_at'])
                    ? ((string) $latest['finished_at'] < (string) $fingerprint['enrolled_at'])
                    : null,
            ]);
            // #endregion
            return false;
        }
        $proof = FingerprintEnrollmentVerification::findByJobId($this->pdo, (int) $latest['job_id']);
        if ($proof && (int) $proof['stored_slot'] === $slot) {
            $ok = (int) $proof['matched_slot'] === $slot;
            // #region agent log
            agent_debug_log('E', 'DirectFingerprintAccessService.php:confirmedEnrollment', 'Proof slot check', [
                'job_id' => (int) $latest['job_id'],
                'stored_slot' => (int) $proof['stored_slot'],
                'matched_slot' => (int) $proof['matched_slot'],
                'expected_slot' => $slot,
                'ok' => $ok,
            ]);
            // #endregion
            return $ok;
        }
        return true;
    }

    private function decision(bool $granted, string $reason, string $message, array $identity = [], bool $success = true): array
    {
        return ['success' => $success, 'access_granted' => $granted, 'reason' => $reason, 'message' => $message, ...$identity];
    }

    private ?bool $hasAccessType = null;

    private function recordDecision(array $decision, DateTimeImmutable $now): void
    {
        $this->hasAccessType ??= (bool) $this->pdo->query("SHOW COLUMNS FROM access_log LIKE 'access_type'")->fetch();
        $denialReason = match ($decision['reason']) {
            'access_granted' => null,
            'not_registered' => 'not_registered',
            'invalid_request', 'ambiguous_slot', 'invalid_fingerprint', 'fingerprint_mismatch', 'enrollment_incomplete', 'import_in_progress' => 'invalid_fingerprint',
            'no_schedule', 'expired_schedule', 'schedule_not_started' => $decision['reason'],
            default => 'unauthorized',
        };
        $extraColumn = $this->hasAccessType ? ', access_type' : '';
        $extraValue = $this->hasAccessType ? ', :access_type' : '';
        // Card + fingerprint entries are logged as Override, with the card's UID.
        $overrideUid = $decision['override_card_uid'] ?? null;
        if ($overrideUid !== null) {
            $extraColumn .= ', rfid_uid';
            $extraValue .= ', :rfid_uid';
        }
        // Staff who entered on their work or room hours: keep those hours on the log.
        $hours = $decision['access_granted'] && empty($decision['schedule_id'])
            ? StaffHoursLog::fields($this->pdo, $decision['user_id'] ?? null, $decision['schedule_kind'] ?? null, ($decision['direction'] ?? '') === 'exit', $now)
            : [];
        foreach (array_keys($hours) as $column) {
            $extraColumn .= ', ' . $column;
            $extraValue .= ', :' . $column;
        }
        $method = $overrideUid !== null ? 'Override' : 'Fingerprint';
        $log = $this->pdo->prepare(
            "INSERT INTO access_log (user_id, fingerprint_id, schedule_id, override_id, access_timestamp, access_status, denial_reason, method_access{$extraColumn})
             VALUES (:user_id, :fingerprint_id, :schedule_id, :override_id, :access_timestamp, :access_status, :denial_reason, '{$method}'{$extraValue})"
        );
        $values = [
            'user_id' => $decision['user_id'] ?? null,
            'fingerprint_id' => $decision['fingerprint_id'] ?? null,
            'schedule_id' => $decision['schedule_id'] ?? null,
            'override_id' => $decision['override_id'] ?? null,
            'access_timestamp' => $now->format('Y-m-d H:i:s'),
            'access_status' => $decision['access_granted'] ? 'granted' : 'denied',
            'denial_reason' => $denialReason,
        ];
        if ($this->hasAccessType) $values['access_type'] = ($decision['direction'] ?? '') === 'exit' ? 'OUT' : 'IN';
        if ($overrideUid !== null) $values['rfid_uid'] = $overrideUid;
        $log->execute($values + $hours);
    }
}
