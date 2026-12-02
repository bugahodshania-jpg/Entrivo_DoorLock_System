#include <WiFi.h>
#include <time.h>
#include <esp_system.h>
// Keep hardware dependencies visible to Arduino's incremental library discovery.
#include <Wire.h>
#include <RTClib.h>
#include <Preferences.h>
#include "Config.h"
#include "API.h"
#include "DoorHardware.h"
#include "DoorStatus.h"
#include "Fingerprint.h"
#include "SensorMemory.h"
#include "Rfid.h"
#include "OfflineExitQueue.h"
#include "AccessCache.h"
#include "WiFiManager.h"
#include "SerialLog.h"

namespace {
    bool sensorReady = false;
    bool waitingForFingerRemoval = true;
    bool fingerprintExitArmed = false;
    bool previousDoorState = false;
    unsigned long lastSensorAttemptAt = 0;
    unsigned long lastJobPollAt = 0;
    unsigned long lastAccessScanAt = 0;
    unsigned long fingerprintExitArmedAt = 0;
    // Sensor slot of the finger that unlocked the door (0 = not unlocked by a
    // fingerprint). Touch-then-fingerprint locking accepts only that finger.
    uint16_t unlockedByFingerSlot = 0;
    // Backend user who unlocked the door (0 = unknown). A locking fingerprint
    // from anyone else is refused by the backend, even after a card entry.
    uint32_t unlockedByUserId = 0;
    // Override Access Card step: the card was tapped, waiting for a fingerprint.
    bool overridePending = false;
    String overrideCardUid;
    String overrideCardName;
    unsigned long overridePendingAt = 0;
    uint8_t overrideTries = 0;
    // 0028 once per outage: the backend has not answered for 60 s. Reset when
    // a status report succeeds again.
    constexpr unsigned long CONNECTION_LOST_ANNOUNCE_MS = 60000UL;
    bool connectionLostAnnounced = false;

    void serviceConnectionAnnouncement() {
        const unsigned long silent = backendSilentMs();
        if (silent < CONNECTION_LOST_ANNOUNCE_MS) {
            if (connectionLostAnnounced) SerialLog::ok("Connection to the backend is back.");
            connectionLostAnnounced = false;
            return;
        }
        if (connectionLostAnnounced) return;
        connectionLostAnnounced = true;
        SerialLog::warn(String("Connection lost for 60 s: offline mode (scheduling ") + doorScheduleMode()
            + (accessCacheUsableNow() ? ", entries checked against the saved schedules)."
                : offlineFingerEntryAllowed() ? ", no saved schedules: enrolled fingers may enter)." : ", emergency card only)."));
        playTrack(AUDIO_CONNECTION_LOST);
    }

    // 15-minute reminder (track 5) for the schedule the room was opened on.
    bool reminderArmed = false;
    unsigned long reminderAt = 0;

    // Who may lock the door with touch + fingerprint; survives a restart.
    void rememberUnlocker(uint16_t fingerSlot, uint32_t userId) {
        unlockedByFingerSlot = fingerSlot;
        unlockedByUserId = userId;
        saveUnlockSlot(fingerSlot);
        saveUnlockUser(userId);
    }

    // Voice prompt for a refusal, from the backend's reason code.
    uint16_t deniedTrack(const String &reason) {
        if (reason == "not_registered") return AUDIO_NOT_REGISTERED;
        if (reason == "no_schedule" || reason == "schedule_not_started") return AUDIO_OUTSIDE_SCHEDULE;
        if (reason == "expired_schedule") return AUDIO_SCHEDULE_EXPIRED;
        return AUDIO_ACCESS_DENIED;
    }

    // An entry checked against the saved schedule copy while the backend is
    // unreachable. Fills the decision like a backend reply (reason, kind and
    // schedule end, so the voice prompts and the 15-minute reminder work).
    // False when there is no usable copy (the older offline rules apply).
    bool applyOfflineAnswer(const OfflineAnswer &answer, String &message, DoorDecision &decision) {
        using DoorAccessCache::Kind;
        using DoorAccessCache::Reason;
        if (answer.result == OfflineCheck::Unavailable) return false;
        decision = DoorDecision{};
        decision.userId = answer.userId;
        if (answer.result == OfflineCheck::NotListed) {
            decision.reason = "not_registered";
            message = "Backend unreachable: not in the saved schedules (not registered, inactive, or no door access).";
            return true;
        }
        const DoorAccessCache::Decision &saved = answer.decision;
        if (answer.result == OfflineCheck::Granted) {
            decision.reason = "access_granted";
            decision.scheduleKind = saved.kind == Kind::Override ? "override"
                : saved.kind == Kind::PermanentOverride ? "permanent_override"
                : saved.kind == Kind::ScheduleOff ? "schedule_off" : "regular";
            decision.secondsRemaining = saved.secondsRemaining;
            decision.scheduleEndEpoch = saved.endEpoch;
            message = "Backend unreachable: allowed by the saved schedules (" + decision.scheduleKind
                + "), entry saved for the access log.";
            return true;
        }
        decision.reason = saved.reason == Reason::NotStarted ? "schedule_not_started"
            : saved.reason == Reason::Expired ? "expired_schedule" : "no_schedule";
        message = "Backend unreachable: no current schedule in the saved copy (" + decision.reason + ").";
        return true;
    }

    // Voice prompt for a granted entry: an approved override and an admin's
    // permanent override use the override track.
    uint16_t entryTrack(const DoorDecision &decision) {
        return decision.scheduleKind == "override" || decision.scheduleKind == "permanent_override"
            ? AUDIO_OVERRIDE_APPROVED : AUDIO_ACCESS_GRANTED;
    }

    // The 15-minute reminder is planned from the schedule END sent by the
    // backend: reminder = end - 15 min, kept in NVS as a Unix time. The
    // countdown runs on millis(), so WiFi loss never affects it. After a
    // restart the reminder is re-armed from that saved time as soon as the
    // clock is known again (backend time or internet time, not the RTC).
    // With several entries the latest end wins; under 15 minutes left there
    // is no reminder.
    constexpr long REMINDER_LEAD_S = 15L * 60L;
    constexpr uint32_t CLOCK_VALID_AFTER = 1700000000UL; // Nov 2023: below = clock not set
    uint32_t reminderEpoch = 0;        // reminder moment as Unix time, 0 = unknown
    uint32_t pendingRestoreEpoch = 0;  // after a restart, waiting for the clock
    uint32_t reminderEndEpoch = 0;     // schedule end the reminder is planned for, 0 = unknown
    // Second play of the reminder (it plays twice).
    bool reminderRepeatPending = false;
    unsigned long reminderRepeatAt = 0;

    bool clockValid() { return time(nullptr) >= static_cast<time_t>(CLOCK_VALID_AFTER); }

    void armReminder(long secondsRemaining, uint32_t scheduleEndEpoch) {
        if (scheduleEndEpoch > reminderEndEpoch) reminderEndEpoch = scheduleEndEpoch;
        if (secondsRemaining <= REMINDER_LEAD_S) return;
        const long untilReminder = secondsRemaining - REMINDER_LEAD_S;
        const unsigned long at = millis() + static_cast<unsigned long>(untilReminder) * 1000UL;
        if (!reminderArmed || static_cast<long>(at - reminderAt) > 0) {
            reminderAt = at;
            reminderArmed = true;
            pendingRestoreEpoch = 0;
            reminderEpoch = scheduleEndEpoch >= CLOCK_VALID_AFTER ? scheduleEndEpoch - static_cast<uint32_t>(REMINDER_LEAD_S)
                : clockValid() ? static_cast<uint32_t>(time(nullptr)) + static_cast<uint32_t>(untilReminder) : 0;
            saveReminderAt(reminderEpoch);
            SerialLog::step("15-minute reminder in " + String(untilReminder / 60) + " min.");
        }
    }

    void cancelReminder() {
        reminderArmed = false;
        reminderEpoch = 0;
        pendingRestoreEpoch = 0;
        saveReminderAt(0);
    }

    // End of the session: when the schedule ends and the door is still
    // unlocked, the user hears a prompt to lock the door before leaving. The
    // countdown runs on millis(), so WiFi loss never affects it. With several
    // entries the latest end wins, and locking the door cancels it.
    bool sessionEndArmed = false;
    unsigned long sessionEndAt = 0;

    void armSessionEnd(long secondsRemaining) {
        if (secondsRemaining <= 0) return;
        const unsigned long at = millis() + static_cast<unsigned long>(secondsRemaining) * 1000UL;
        if (!sessionEndArmed || static_cast<long>(at - sessionEndAt) > 0) {
            sessionEndAt = at;
            sessionEndArmed = true;
            SerialLog::step("End-of-session prompt in " + String(secondsRemaining / 60) + " min.");
        }
    }

    void serviceSessionEnd() {
        if (!sessionEndArmed || static_cast<long>(millis() - sessionEndAt) < 0) return;
        sessionEndArmed = false;
        if (!isDoorUnlocked()) return;
        SerialLog::step("The schedule has ended and the door is still unlocked: lock-the-door prompt.");
        playTrack(AUDIO_SESSION_ENDED);
    }

    void playReminder() {
        cancelReminder();
        SerialLog::step("Reminder: 15 minutes left in the scheduled session (plays twice).");
        playTrack(AUDIO_REMINDER);
        reminderRepeatPending = true;
        reminderRepeatAt = millis() + REMINDER_REPEAT_DELAY_MS;
    }

    void serviceReminderRepeat() {
        if (!reminderRepeatPending || static_cast<long>(millis() - reminderRepeatAt) < 0) return;
        reminderRepeatPending = false;
        if (isDoorUnlocked()) playTrack(AUDIO_REMINDER);
    }

    // After a restart: re-arm the saved reminder once the clock is known. If
    // its moment passed during the restart but the schedule has not ended yet
    // (less than 15 min late), play it right away.
    void restoreReminderFromClock() {
        const uint32_t epoch = pendingRestoreEpoch;
        pendingRestoreEpoch = 0;
        const long untilReminder = static_cast<long>(epoch) - static_cast<long>(time(nullptr));
        if (untilReminder > 24L * 3600L || untilReminder <= -REMINDER_LEAD_S) {
            cancelReminder();
            SerialLog::step("Saved 15-minute reminder is no longer due (the schedule has ended).");
            return;
        }
        if (untilReminder <= 0) { playReminder(); return; }
        reminderAt = millis() + static_cast<unsigned long>(untilReminder) * 1000UL;
        reminderArmed = true;
        reminderEpoch = epoch;
        SerialLog::step("15-minute reminder restored after the restart: in " + String(untilReminder / 60) + " min.");
    }

    void serviceReminder() {
        if (pendingRestoreEpoch && clockValid()) restoreReminderFromClock();
        if (reminderArmed && static_cast<long>(millis() - reminderAt) >= 0) playReminder();
        serviceReminderRepeat();
    }

    // The schedule's end can be edited while the room is in use. Each door
    // status reply carries its current end; when it changed, the reminder (and
    // the end-of-session prompt) is planned again from the new end, even if the
    // reminder already played for the old end.
    void replanFromSessionEnd(uint32_t endEpoch, long secondsLeft) {
        if (!isDoorUnlocked() || endEpoch < CLOCK_VALID_AFTER || secondsLeft <= 0 || endEpoch == reminderEndEpoch) return;
        const bool endWasKnown = reminderEndEpoch != 0;
        reminderEndEpoch = endEpoch;
        sessionEndAt = millis() + static_cast<unsigned long>(secondsLeft) * 1000UL;
        sessionEndArmed = true;
        if (secondsLeft > REMINDER_LEAD_S) {
            const long untilReminder = secondsLeft - REMINDER_LEAD_S;
            reminderAt = millis() + static_cast<unsigned long>(untilReminder) * 1000UL;
            reminderArmed = true;
            pendingRestoreEpoch = 0;
            reminderEpoch = endEpoch - static_cast<uint32_t>(REMINDER_LEAD_S);
            saveReminderAt(reminderEpoch);
            SerialLog::step("Schedule end changed: 15-minute reminder re-planned, in " + String(untilReminder / 60) + " min.");
        } else if (endWasKnown) {
            // Moved to under 15 minutes from now: remind right away.
            SerialLog::step("Schedule end changed to under 15 minutes from now.");
            playReminder();
        }
    }

    String reminderStatus() {
        if (reminderArmed) {
            const long left = static_cast<long>(reminderAt - millis()) / 1000L;
            return "in " + String(left / 60) + " min " + String(left % 60) + " s";
        }
        if (pendingRestoreEpoch) return "saved; waiting for internet time to restore it";
        return "none";
    }

    void printStatus() {
        SerialLog::section("DOOR CONTROLLER STATUS");
        SerialLog::kv("Door", isDoorUnlocked() ? "UNLOCKED" : "LOCKED");
        SerialLog::kv("Relay pin", relayPinIsActive() ? "ON (unlock level)" : "OFF (lock level)");
        SerialLog::kv("EXIT touch armed", isExitAuthorized() ? "yes" : "no");
        SerialLog::kv("15-min reminder", reminderStatus());
        SerialLog::kv("Scheduling (portal)", String(doorScheduleMode()) + (offlineFingerEntryAllowed() ? " (enrolled fingers may enter while offline)" : " (offline: emergency card only)"));
        SerialLog::kv("Clock", clockValid() ? "set (backend / internet time)" : "not set yet (waiting for internet)");
        SerialLog::kv("Offline exits waiting", String(offlineExitCount()));
        SerialLog::kv("Offline schedules", accessCacheSummary());
        SerialLog::kv("Fingerprint exit", fingerprintExitArmed ? "waiting for a finger" : "touch after the door is unlocked");
        SerialLog::kv("Locking finger", unlockedByFingerSlot ? "sensor slot " + String(unlockedByFingerSlot)
            : unlockedByUserId ? "any finger of user " + String(unlockedByUserId) : String("any registered finger"));
        SerialLog::kv("Fingerprint sensor", sensorReady ? "ready" : "UNAVAILABLE");
        if (overridePending) SerialLog::kv("Override card", overrideCardName + ": waiting for a fingerprint");
        SerialLog::kv("WiFi", WiFi.status() == WL_CONNECTED ? String("connected (") + WiFi.localIP().toString() + ")"
                              : isWiFiConnecting() ? String("connecting...") : String("OFFLINE"));
        SerialLog::kv("Backend", SERVER_URL);
        SerialLog::kv("Device token", String(DOOR_DEVICE_TOKEN).length() ? "configured" : "MISSING - set Config.h and backend/.env");
        SerialLog::kv("Enrollment device", String(ENROLLMENT_DEVICE_ID));
        SerialLog::blank();
        SerialLog::step("Identities and schedules are verified by the backend; offline, by the saved schedules.");
        SerialLog::step("Serial commands: M = status, T = RTC time, L = lock, U = unlock (relay test), R = play the 15-min reminder (audio test).");
        if (!sensorReady) SerialLog::debug("Sensor unavailable: check the R307S wiring/power. It is retried automatically.");
        if (WiFi.status() != WL_CONNECTED && !isWiFiConnecting()) SerialLog::debug("WiFi offline: check WIFI_SSID / WIFI_PASSWORD in Config.h.");
        SerialLog::blank();
    }

    void readSerialCommands() {
        while (Serial.available() > 0) {
            const char command = Serial.read();
            if (command == 'm' || command == 'M') printStatus();
            else if (command == 't' || command == 'T') { printDeviceTime(); Serial.println(); }
            else if (command == 'l' || command == 'L') lockDoorRelay();
            else if (command == 'r' || command == 'R') {
                // Audio test only: the planned reminder is not changed.
                Serial.println("[TEST] R: playing the 15-minute reminder (0005.mp3).");
                playTrack(AUDIO_REMINDER);
            }
            else if (command == 'u' || command == 'U') {
                // Hardware test: drive the relay without a credential.
                Serial.println("[TEST] U: unlocking from the Serial Monitor (relay test). Type L to lock.");
                if (isDoorUnlocked()) Serial.println("[TEST] The firmware already thinks the door is UNLOCKED. Type L first, then U.");
                openDoorRelay(AUDIO_DOOR_UNLOCK);
            }
        }
    }

    // Emergency cards that open the door even when the backend is unreachable:
    // the built-in card (Secrets.h) and the portal card saved in NVS. Both work.
    bool isBuiltInEmergencyCard(const String &uid) {
        return builtInCardName(uid.c_str()) != nullptr;
    }

    bool isOfflineAccessCard(const String &uid) {
        return isBuiltInEmergencyCard(uid) || isPortalEmergencyCard(uid);
    }

    String emergencyCardName(const String &uid) {
        const char *builtIn = builtInCardName(uid.c_str());
        return builtIn ? String(builtIn) : String(portalEmergencyCardName());
    }

    void discardBufferedScans() {
        waitingForFingerRemoval = true;
        fingerprintExitArmed = false;
        resetRfidReaders();
    }

    // Override Access Card: tapped at the entrance, it asks for a fingerprint.
    // The card proves permission and the finger says who: faculty and staff
    // the card allows enter at any time, without a schedule. The finger must
    // follow within OVERRIDE_CARD_FINGER_WINDOW_MS, with at most
    // OVERRIDE_CARD_MAX_TRIES unrecognized tries. One decision per tap.
    // (Override card state is declared at the top of this namespace.)

    void cancelOverridePending() {
        overridePending = false;
        overrideCardUid = "";
        overrideCardName = "";
        overrideTries = 0;
    }

    void startOverridePending(const String &uid, const String &name, bool offline) {
        if (isDoorUnlocked()) {
            SerialLog::result(false, "Override card: the door is already unlocked", "Nothing to do.");
            return;
        }
        if (!sensorReady) {
            SerialLog::result(false, "Override card: the fingerprint sensor is unavailable", "The door stays locked.");
            playDeniedFeedback();
            return;
        }
        overridePending = true;
        overrideCardUid = uid;
        overrideCardName = name.length() ? name : String("Override Access Card");
        overridePendingAt = millis();
        overrideTries = 0;
        SerialLog::kv("Override card", overrideCardName + (offline ? " (checked against the saved copy: offline)" : ""));
        SerialLog::step("Scan a fingerprint within " + String(OVERRIDE_CARD_FINGER_WINDOW_MS / 1000UL)
            + " s (faculty and staff only, up to " + String(OVERRIDE_CARD_MAX_TRIES) + " tries).");
        playTrack(AUDIO_OVERRIDE_CARD_SCAN);
    }

    // No fingerprint in time: cancelled, and the attempt is logged.
    void serviceOverridePending() {
        if (!overridePending || millis() - overridePendingAt < OVERRIDE_CARD_FINGER_WINDOW_MS) return;
        const String uid = overrideCardUid;
        cancelOverridePending();
        SerialLog::section("DOOR ACCESS  OVERRIDE CARD");
        SerialLog::result(false, "Override card cancelled", "No fingerprint was scanned in time. Tap the card again.");
        playDeniedFeedback(AUDIO_OVERRIDE_CARD_CANCELLED);
        reportOverrideCardFailure(uid, true);
    }

    bool scanRfid() {
        String uid;
        bool isExit = false;
        if (!pollRfidReader(uid, isExit)) return false;
        SerialLog::section(String("DOOR ACCESS  RFID ") + (isExit ? "EXIT" : "ENTRY"));
        SerialLog::kv("Card UID", uid);
        // Any card tap ends a pending override card step (tapping it again starts over).
        if (overridePending) {
            SerialLog::step("A card was tapped: the pending override card step is cancelled.");
            cancelOverridePending();
        }
        String message;
        DoorDecision decision;
        bool backendUnreachable = false;
        // Every card scan is numbered, so a door use reaches the access log
        // exactly once: online now, or later from the offline queue.
        char exitEventId[33] = {};
        newDoorEventId(exitEventId);
        bool granted = authorizeRfid(uid, isExit, message, &decision, &backendUnreachable, exitEventId);
        bool grantedOffline = false;
        bool savedScheduleAnswered = false; // a refusal from the saved copy keeps its own voice prompt
        // Override Access Card at the entrance: a fingerprint must follow.
        if (!isExit && !granted && decision.reason == "fingerprint_required") {
            startOverridePending(uid, decision.cardName, false);
            discardBufferedScans();
            return true;
        }
        if (!isExit && !granted && backendUnreachable && !isOfflineAccessCard(uid) && isOfflineOverrideCard(uid)) {
            startOverridePending(uid, "", true);
            discardBufferedScans();
            return true;
        }
        if (!granted && backendUnreachable && isOfflineAccessCard(uid)) {
            // Connection lost: the emergency card works locally, same in/out process.
            granted = grantedOffline = true;
            decision = DoorDecision{};
            message = String("Backend unreachable: ") + emergencyCardName(uid) + (isExit
                ? " (emergency card) accepted locally (exit saved for the access log)."
                : " (emergency card) accepted locally (entry saved for the access log).");
            SerialLog::warn(String("[OFFLINE] ") + emergencyCardName(uid) + " (emergency card " + uid + ") used without the backend.");
        }
        else if (!granted && backendUnreachable && isExit) {
            // Nobody may be trapped by an outage. The exit reader is inside the
            // room and registered cards cannot be checked offline, so any card
            // here opens the door to leave and arms touch-to-lock. Never entry.
            granted = grantedOffline = true;
            decision = DoorDecision{};
            message = "Backend unreachable: exit allowed locally (saved for the access log).";
            SerialLog::warn("[OFFLINE] Exit reader used without the backend. Card " + uid + ".");
        }
        else if (!granted && backendUnreachable) {
            // Entrance card: checked against the saved schedules when there is a usable copy.
            const OfflineAnswer answer = checkOfflineCard(uid);
            savedScheduleAnswered = applyOfflineAnswer(answer, message, decision);
            if (answer.result == OfflineCheck::Granted) {
                granted = grantedOffline = true;
                SerialLog::warn("[OFFLINE] Card " + uid + " let in by the saved schedules.");
            }
        }
        // The IN or OUT the backend could not record is kept and uploaded later.
        if (grantedOffline) queueOfflineExit(exitEventId, uid, 0, !isExit);
        // An emergency card at the exit reader opens the door and, like any exit
        // card, arms touch-only locking: touching the sensor locks it, no
        // fingerprint is needed. The exit is logged by the card UID.
        const bool emergencyExit = isExit && granted && (decision.emergencyCard || isOfflineAccessCard(uid));
        const bool lockedIn = isExit && !isDoorUnlocked();
        const bool alreadyOpen = !isExit && isDoorUnlocked();
        SerialLog::result(granted, granted
            ? (emergencyExit ? (isOfflineAccessCard(uid) ? emergencyCardName(uid) : String("Emergency card"))
                    + ": door unlocked. Touch the sensor to lock"
                : lockedIn ? "Exit approved, door unlocked so you can leave. Touch outside to lock"
                : isExit ? "Exit approved, touch to lock"
                : alreadyOpen ? "Entry recorded, the door is already unlocked"
                : "Access granted, door unlocked")
            : "Access denied", message);
        // 0013 (offline) plays only when the backend gave no answer; a refusal
        // from the backend keeps its own track (0002, 0003, 0004, 0006).
        // 0012 (emergency card) plays only at the EXIT reader, and only when the
        // emergency card was accepted locally because the backend is offline.
        // Online (the backend answered), the emergency card plays 0011 like any
        // exit card. At the entrance it never plays.
        const bool offlineEmergencyExit = isExit && granted && grantedOffline && isOfflineAccessCard(uid);
        const uint16_t exitTrack = offlineEmergencyExit ? AUDIO_EMERGENCY_CARD : AUDIO_EXIT_VERIFIED;
        if (!granted) playDeniedFeedback(backendUnreachable && !savedScheduleAnswered ? AUDIO_OFFLINE : deniedTrack(decision.reason));
        else if (emergencyExit) {
            if (lockedIn) {
                openDoorRelay(exitTrack);
                // Unlocker unknown: any registered finger may lock (touch first).
                rememberUnlocker(0, 0);
            }
            else playTrack(exitTrack);
            authorizeExit(); // Touch alone locks now, as after any exit card.
            SerialLog::step("To lock: touch the sensor.");
        }
        else if (isExit) {
            // The exit reader is inside: a locked door is opened only to let
            // this user out, then touch outside locks it again.
            // Either way the user hears that the card was accepted and what to do next.
            if (lockedIn) {
                openDoorRelay(AUDIO_EXIT_VERIFIED);
                rememberUnlocker(0, decision.userId);
            }
            else playTrack(AUDIO_EXIT_VERIFIED);
            authorizeExit();
        }
        else if (alreadyOpen) {
            // Arrival through an open door (e.g. the instructor is inside): it is
            // logged by the backend; the lock state and locking finger stay as they are.
            playTrack(entryTrack(decision));
            armReminder(decision.secondsRemaining, decision.scheduleEndEpoch);
            armSessionEnd(decision.secondsRemaining);
        }
        else {
            // Online or offline, a let-in entry hears the normal entry track
            // (0001 access granted, or the override track). An offline entry
            // is still saved and reaches the access log when the connection returns.
            openDoorRelay(entryTrack(decision));
            // Card entry: touch + any finger of this same user locks.
            rememberUnlocker(0, decision.userId);
            armReminder(decision.secondsRemaining, decision.scheduleEndEpoch);
            armSessionEnd(decision.secondsRemaining);
        }
        discardBufferedScans();
        return true;
    }

    void retryFingerprintConnection() {
        sensorReady = false;
        lastSensorAttemptAt = millis();
        waitingForFingerRemoval = true;
        SerialLog::fail("Fingerprint communication lost. RFID remains available; retrying the sensor.");
        SerialLog::debug("Check the R307S TX/RX wires and power. A loose wire gives 0x01 / 0xFE / 0xFF.");
    }

    // Voice prompt for a refused override card + fingerprint.
    uint16_t overrideDeniedTrack(const String &reason) {
        if (reason == "override_not_allowed") return AUDIO_OVERRIDE_CARD_REFUSED;
        return deniedTrack(reason);
    }

    // The finger scanned while an override card step is pending.
    void handleOverrideFinger(const DoorFingerprintSearch::Result &match) {
        SerialLog::kv("Override card", overrideCardName);
        if (match.outcome != DoorFingerprintSearch::Outcome::Matched) {
            if (match.outcome == DoorFingerprintSearch::Outcome::CommunicationError && match.standardStatus != 0xFE) retryFingerprintConnection();
            if (match.outcome != DoorFingerprintSearch::Outcome::NoMatch) {
                // A sensor error is not a try: scan again.
                SerialLog::result(false, "Override card: the finger could not be read", "Scan the finger again.");
                playDeniedFeedback(AUDIO_OVERRIDE_CARD_RETRY);
                return;
            }
            ++overrideTries;
            if (overrideTries < OVERRIDE_CARD_MAX_TRIES) {
                SerialLog::result(false, "Override card: fingerprint not recognized",
                    String(OVERRIDE_CARD_MAX_TRIES - overrideTries) + " tries left.");
                playDeniedFeedback(AUDIO_OVERRIDE_CARD_RETRY);
                return;
            }
            const String uid = overrideCardUid;
            cancelOverridePending();
            SerialLog::result(false, "Override card cancelled", "The fingerprint was not recognized " + String(OVERRIDE_CARD_MAX_TRIES) + " times.");
            playDeniedFeedback(AUDIO_OVERRIDE_CARD_CANCELLED);
            reportOverrideCardFailure(uid, false);
            return;
        }

        const String uid = overrideCardUid;
        cancelOverridePending(); // one decision per card tap
        SerialLog::kv("Matched slot", String(match.matchedSlot) + " (confidence " + String(match.confidence) + ")");
        String message;
        DoorDecision decision;
        bool backendUnreachable = false;
        char eventId[33] = {};
        newDoorEventId(eventId);
        bool granted = authorizeMatchedFingerprint(match.matchedSlot, message, false, nullptr, &decision, 0,
            &backendUnreachable, eventId, uid.c_str());
        bool savedCopyAnswered = false;
        if (!granted && backendUnreachable) {
            // Offline: the saved copy lists override cards and who may use them.
            const OfflineAnswer answer = checkOfflineOverride(uid, match.matchedSlot);
            savedCopyAnswered = answer.result != OfflineCheck::Unavailable;
            decision = DoorDecision{};
            decision.userId = answer.userId;
            if (answer.result == OfflineCheck::Granted) {
                granted = true;
                decision.reason = "access_granted";
                decision.scheduleKind = "override_card";
                message = "Backend unreachable: override card + fingerprint allowed by the saved copy (entry saved for the access log).";
                SerialLog::warn("[OFFLINE] Override card " + uid + " + finger (slot " + String(match.matchedSlot) + ") let in by the saved copy.");
                queueOfflineExit(eventId, uid, match.matchedSlot, true);
            } else if (answer.result == OfflineCheck::Denied) {
                decision.reason = "override_not_allowed";
                message = "Backend unreachable: this person may not use the override card (saved copy).";
            } else if (answer.result == OfflineCheck::NotListed) {
                decision.reason = "not_registered";
                message = "Backend unreachable: this finger or card is not in the saved copy.";
            }
        }
        SerialLog::result(granted, granted ? "Override access granted, door unlocked" : "Override access refused", message);
        if (granted) {
            openDoorRelay(AUDIO_OVERRIDE_CARD_GRANTED);
            rememberUnlocker(match.matchedSlot, decision.userId);
            SerialLog::step("To lock: touch the sensor, then scan this same finger (slot " + String(match.matchedSlot) + ").");
            discardBufferedScans();
            return;
        }
        playDeniedFeedback(backendUnreachable && !savedCopyAnswered ? AUDIO_OFFLINE : overrideDeniedTrack(decision.reason));
    }

    void scanFingerprint(bool isExit) {
        const uint8_t imageStatus = finger.getImage();
        if (DoorFingerprintSearch::communicationError(imageStatus)) {
            logFingerprintStatus("image", imageStatus);
            retryFingerprintConnection();
            return;
        }
        if (imageStatus == FINGERPRINT_NOFINGER) {
            waitingForFingerRemoval = false;
            return;
        }
        if (waitingForFingerRemoval) return;
        waitingForFingerRemoval = true;
        SerialLog::clearStatus();
        SerialLog::section(String("DOOR ACCESS  FINGERPRINT ") + (isExit ? "EXIT" : !isExit && overridePending ? "ENTRY (OVERRIDE CARD)" : "ENTRY"));
        if (imageStatus != FINGERPRINT_OK) {
            logFingerprintStatus("image", imageStatus);
            SerialLog::result(false, "Fingerprint could not be read", "Remove your finger and try again.");
            playDeniedFeedback();
            return;
        }
        bool fingerLifted = false;
        const DoorFingerprintSearch::Result match = identifySettledFingerprintForAccess(fingerLifted);
        if (fingerLifted) {
            SerialLog::step("Finger lifted before the scan settled. Nothing was checked.");
            SerialLog::blank();
            waitingForFingerRemoval = false;
            return;
        }
        if (!isExit && overridePending) {
            handleOverrideFinger(match);
            return;
        }
        if (match.outcome != DoorFingerprintSearch::Outcome::Matched) {
            if (match.outcome == DoorFingerprintSearch::Outcome::CommunicationError &&
                match.standardStatus != 0xFE) retryFingerprintConnection();
            SerialLog::result(false, "Fingerprint not recognized by Sensor A",
                "No stored slot matched this finger. Door stays locked.");
            playDeniedFeedback(match.outcome == DoorFingerprintSearch::Outcome::NoMatch ? AUDIO_NOT_REGISTERED : AUDIO_ACCESS_DENIED);
            // Only a completed search with no match is an unregistered finger;
            // sensor or communication errors are not reported as a person.
            if (match.outcome == DoorFingerprintSearch::Outcome::NoMatch) reportUnrecognizedFingerprint(isExit);
            return;
        }
        SerialLog::kv("Matched slot", String(match.matchedSlot) + " (confidence " + String(match.confidence) + ")");
        if (isExit && unlockedByFingerSlot != 0 && match.matchedSlot != unlockedByFingerSlot) {
            // Locking after a fingerprint entry needs the exact finger that unlocked.
            SerialLog::result(false, "Wrong finger: the door stays unlocked",
                "Lock with the same finger that unlocked the door (sensor slot " + String(unlockedByFingerSlot)
                + "). Touch the sensor again, then scan that finger.");
            playDeniedFeedback();
            fingerprintExitArmed = false;
            return;
        }
        String message;
        bool exitOnly = false;
        DoorDecision decision;
        bool backendUnreachable = false;
        char exitEventId[33] = {};
        newDoorEventId(exitEventId);
        bool granted = authorizeMatchedFingerprint(match.matchedSlot, message, isExit, &exitOnly, &decision, unlockedByUserId,
            &backendUnreachable, exitEventId);
        bool savedScheduleAnswered = false; // a refusal from the saved copy keeps its own voice prompt
        if (!granted && backendUnreachable && !isExit) {
            const OfflineAnswer answer = checkOfflineFinger(match.matchedSlot);
            savedScheduleAnswered = applyOfflineAnswer(answer, message, decision);
            if (answer.result == OfflineCheck::Granted) {
                // The saved schedules (today and the next 7 days) allow this entry.
                granted = true;
                SerialLog::warn("[OFFLINE] Finger (slot " + String(match.matchedSlot) + ") let in by the saved schedules.");
                queueOfflineExit(exitEventId, "", match.matchedSlot, true);
            } else if (!savedScheduleAnswered && offlineFingerEntryAllowed()) {
                // No usable saved copy and scheduling is Auto or Off: the
                // matched slot proves an enrolled finger, so it may enter
                // without a schedule check. Saved and added to the access log later.
                granted = true;
                decision = DoorDecision{};
                message = String("Backend unreachable: enrolled finger (slot ") + match.matchedSlot
                    + ") let in with scheduling " + doorScheduleMode() + " (no saved schedules; entry saved for the access log).";
                SerialLog::warn("[OFFLINE] Enrolled finger entered without the backend (no saved schedules).");
                queueOfflineExit(exitEventId, "", match.matchedSlot, true);
            }
        }
        if (!granted && backendUnreachable && isExit && (unlockedByFingerSlot != 0 || unlockedByUserId == 0)) {
            // Connection lost: the slot check above already proved this is the
            // finger that unlocked the door, or nobody is known to have unlocked
            // it (emergency card), so any registered finger may lock it.
            granted = true;
            message = unlockedByFingerSlot != 0
                ? "Backend unreachable: same finger confirmed locally (exit saved for the access log)."
                : "Backend unreachable: registered finger locked the door (exit saved for the access log).";
            SerialLog::warn("[OFFLINE] Door locked by a registered finger, without the backend.");
            queueOfflineExit(exitEventId, "", match.matchedSlot);
        }
        SerialLog::result(granted, granted
            ? (isExit ? "Exit granted, door locked"
                : exitOnly ? "Exit only: door unlocked so you can leave. Touch outside to lock"
                : "Access granted, door unlocked")
            : isExit ? "Lock refused: the door stays unlocked"
            : savedScheduleAnswered ? "Access denied by the saved schedules (offline)" : "Access denied by backend", message);
        // A refused lock ends this attempt: touch again, then scan the right finger.
        if (!granted && isExit) fingerprintExitArmed = false;
        if (!granted && message.indexOf("not linked") >= 0)
            SerialLog::debug("Slot " + String(match.matchedSlot) + " has no database fingerprint. Delete it in Sensor Memory or re-enroll.");
        if (granted) {
            if (isExit) lockDoorRelay(AUDIO_ROOM_LOCKED);
            else if (exitOnly) {
                // Schedule over but the user is still inside: open only so
                // they can leave, with touch-to-lock armed behind them.
                openDoorRelay(AUDIO_DOOR_UNLOCK);
                authorizeExit();
                rememberUnlocker(0, decision.userId);
            }
            else {
                openDoorRelay(entryTrack(decision)); // same voice online and offline
                rememberUnlocker(match.matchedSlot, decision.userId);
                armReminder(decision.secondsRemaining, decision.scheduleEndEpoch);
                armSessionEnd(decision.secondsRemaining);
                SerialLog::step("To lock: touch the sensor, then scan this same finger (slot " + String(unlockedByFingerSlot) + ").");
            }
            discardBufferedScans();
        } else playDeniedFeedback(backendUnreachable && !savedScheduleAnswered ? AUDIO_OFFLINE : deniedTrack(decision.reason));
    }
}

void setup() {
    // Set both relay outputs to idle before serial, sensor, or network initialization.
    initDoorHardware();
    Serial.begin(115200);
    delay(50);
    SerialLog::section("ENTRIVO DOOR CONTROLLER  BOOT");
    SerialLog::step("Combined door controller and fingerprint enrollment starting.");
    const esp_reset_reason_t resetReason = esp_reset_reason();
    SerialLog::kv("Last restart", resetReason == ESP_RST_BROWNOUT ? "BROWNOUT (power dip, e.g. WiFi current spike)"
        : resetReason == ESP_RST_POWERON ? "power on"
        : resetReason == ESP_RST_SW ? "software restart"
        : (resetReason == ESP_RST_PANIC || resetReason == ESP_RST_INT_WDT || resetReason == ESP_RST_TASK_WDT || resetReason == ESP_RST_WDT)
            ? "crash / watchdog" : "other (" + String(static_cast<int>(resetReason)) + ")");
    if (doorWasRestoredUnlocked()) {
        // The relay was re-energized in initDoorHardware(); keep the finger that opened it.
        unlockedByFingerSlot = restoredUnlockSlot();
        unlockedByUserId = restoredUnlockUser();
        SerialLog::warn("Door was UNLOCKED before the restart: it stays unlocked (solenoid re-opened)."
            + String(unlockedByFingerSlot ? " Locking finger: slot " + String(unlockedByFingerSlot) + "." : ""));
    }
    previousDoorState = isDoorUnlocked();
    initDoorFeedback();
    // Needs the RTC (started in initDoorFeedback) to measure the restart gap.
    // A reminder saved before the restart is restored once the clock is known.
    // Values below CLOCK_VALID_AFTER are old RTC-based saves: dropped.
    if (doorWasRestoredUnlocked() && restoredReminderAt() >= CLOCK_VALID_AFTER) {
        pendingRestoreEpoch = restoredReminderAt();
        SerialLog::step("A 15-minute reminder was planned before the restart; it is restored once internet time is known.");
    } else saveReminderAt(0);
    sensorReady = initFingerprint();
    lastSensorAttemptAt = millis();
    initRfidReaders();
    SerialLog::step("RFID readers ready.");
    initOfflineExits();
    initAccessCache();
    connectWiFi();
    // Internet time (UTC) for the reminder; the backend's time also sets it.
    configTime(0, 0, "pool.ntp.org", "time.google.com");
    initDoorStatus(isDoorUnlocked());
    printStatus();
}

void loop() {
    updateDoorHardware();
    syncRtcFromClock(); // keeps the DS3231 right for offline schedule checks
    serviceReminder();
    serviceSessionEnd();
    serviceConnectionAnnouncement();
    {
        uint32_t endEpoch = 0;
        long secondsLeft = -1;
        if (takeSessionEnd(endEpoch, secondsLeft)) replanFromSessionEnd(endEpoch, secondsLeft);
        // Remote lock / unlock from a Super Admin in the portal.
        int32_t commandId = 0;
        bool unlock = false;
        if (takeDoorCommand(commandId, unlock)) {
            SerialLog::section(unlock ? "REMOTE UNLOCK (portal)" : "REMOTE LOCK (portal)");
            if (unlock && !isDoorUnlocked()) {
                openDoorRelay(AUDIO_DOOR_UNLOCK);
                rememberUnlocker(0, 0); // Unlocker unknown: touch, then any registered finger, or the portal, locks.
            } else if (!unlock && isDoorUnlocked()) {
                lockDoorRelay(AUDIO_DOOR_LOCKED);
            } else {
                SerialLog::step(unlock ? "The door is already unlocked." : "The door is already locked.");
            }
            confirmDoorCommand(commandId);
        }
    }
    readSerialCommands();
    if (previousDoorState != isDoorUnlocked()) {
        previousDoorState = isDoorUnlocked();
        if (!previousDoorState) {
            rememberUnlocker(0, 0); // Locked: clear the current occupant.
            cancelReminder(); // The room was locked: the session is over.
            reminderEndEpoch = 0;
            reminderRepeatPending = false;
            sessionEndArmed = false;
        }
        if (previousDoorState) interruptSensorMemoryRead();
        if (overridePending) cancelOverridePending(); // opened by something else
        discardBufferedScans();
    }

    // Once EXIT is approved, only door status reports (short, so the portal keeps
    // showing the real state) may use the network. A tap during one is latched.
    if (isDoorUnlocked() && isExitAuthorized()) { serviceDoorStatus(true); delay(2); return; }
    ensureWiFiConnected();
    serviceDoorStatus();
    serviceOfflineExits(); // Exits saved during an outage reach the access log.
    if (isDoorUnlocked()) {
        scanRfid(); // Student exit card arms the outside touch. It does not lock by itself.
        if (consumeFingerprintExitTouch()) {
            fingerprintExitArmed = true;
            fingerprintExitArmedAt = millis();
            waitingForFingerRemoval = true;
        }
        if (fingerprintExitArmed && millis() - fingerprintExitArmedAt >= FINGERPRINT_EXIT_WINDOW_MS) {
            fingerprintExitArmed = false;
            waitingForFingerRemoval = true;
            SerialLog::warn("[TOUCH] Fingerprint exit timed out. The door stays unlocked.");
        }
        if (!sensorReady && millis() - lastSensorAttemptAt >= SENSOR_RETRY_INTERVAL_MS) {
            lastSensorAttemptAt = millis();
            sensorReady = initFingerprint();
            waitingForFingerRemoval = true;
        }
        if (sensorReady && fingerprintExitArmed && millis() - lastAccessScanAt >= ACCESS_SCAN_INTERVAL_MS) {
            lastAccessScanAt = millis();
            scanFingerprint(true);
        }
        delay(2);
        return;
    }

    const unsigned long now = millis();
    if (!sensorReady && now - lastSensorAttemptAt >= SENSOR_RETRY_INTERVAL_MS) {
        lastSensorAttemptAt = now;
        sensorReady = initFingerprint();
        discardBufferedScans();
    }

    // Retry pending results even if the sensor was disconnected after storing the model.
    if ((sensorReady || isFingerprintWorkPending()) && now - lastJobPollAt >= ENROLLMENT_POLL_INTERVAL_MS) {
        const bool handled = checkPendingDirectImport() || checkPendingEnrollment();
        lastJobPollAt = millis();
        if (handled) {
            if (overridePending) { SerialLog::warn("[OVERRIDE CARD] A fingerprint job started: the override card step is cancelled."); cancelOverridePending(); }
            interruptSensorMemoryRead();
            discardBufferedScans();
            return;
        }
    }
    if (isFingerprintWorkPending()) { delay(2); return; }
    // Override card waiting for a finger: keep the loop quick, and time it out.
    serviceOverridePending();
    // Locked and idle: fetch a newer saved schedule copy when the backend has one.
    if (!overridePending) serviceAccessCache();

    if (!overridePending && serviceSensorMemory(sensorReady)) { discardBufferedScans(); delay(2); return; }

    if (scanRfid()) return;
    if (sensorReady && millis() - lastAccessScanAt >= ACCESS_SCAN_INTERVAL_MS) {
        lastAccessScanAt = millis();
        scanFingerprint(false);
    }
    delay(2);
}
