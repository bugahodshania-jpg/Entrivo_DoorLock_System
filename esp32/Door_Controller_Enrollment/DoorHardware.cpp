#include <Arduino.h>
#include <Wire.h>
#include <RTClib.h>
#include <driver/gpio.h>
#include <Preferences.h>
#include <time.h>
#include "Config.h"
#include "DoorHardware.h"
#include "DoorStatus.h"

static_assert(DOOR_RELAY_PIN != FP_RX_PIN && DOOR_RELAY_PIN != FP_TX_PIN,
              "The lock and fingerprint UART must use different GPIOs.");
static_assert(FP_UART_INDEX != DFPLAYER_UART_INDEX, "Fingerprint and DFPlayer need separate UARTs.");
static_assert(DOOR_RELAY_ACTIVE_LEVEL != DOOR_RELAY_IDLE_LEVEL, "Relay levels must differ.");

namespace {
    HardwareSerial mp3(DFPLAYER_UART_INDEX);
    RTC_DS3231 rtc;
    bool rtcReady = false;
    bool audioReady = false;
    bool unlocked = false;
    bool exitAuthorized = false;
    bool previousTouch = false;
    bool fingerprintExitTouchPending = false;
    unsigned long lastTouchAt = 0;
    unsigned long lastLockedTouchMsgAt = 0;
    bool restoredUnlocked = false;

    // Non-volatile door state ("door" namespace): written only on a change.
    Preferences doorStore;
    bool doorStoreReady = false;

    // Catches a tap on the touch sensor while the main loop is busy with a
    // door status report, so armed touch-to-lock never misses it.
    volatile bool touchEdgeLatched = false;
    void IRAM_ATTR onTouchEdge() { touchEdgeLatched = true; }

    // Relay diagnostics: the level actually read back from the GPIO after a write.
    void logRelay(const char *action) {
        Serial.print("[RELAY] ");
        Serial.print(action);
        Serial.print(": GPIO");
        Serial.print(DOOR_RELAY_PIN);
        Serial.print(" is now ");
        Serial.print(digitalRead(DOOR_RELAY_PIN) == HIGH ? "HIGH" : "LOW");
        Serial.print(" (unlock = ");
        Serial.print(DOOR_RELAY_ACTIVE_LEVEL == HIGH ? "HIGH" : "LOW");
        Serial.println(").");
    }

    void saveUnlocked(bool value) {
        if (doorStoreReady && doorStore.getBool("unlocked", false) != value) doorStore.putBool("unlocked", value);
    }
    constexpr unsigned long LOCKED_TOUCH_MSG_COOLDOWN_MS = 5000UL;

    void mp3Command(uint8_t command, uint16_t value) {
        if (!audioReady) return;
        uint8_t packet[10] = {0x7E, 0xFF, 0x06, command, 0x00,
            static_cast<uint8_t>(value >> 8), static_cast<uint8_t>(value), 0, 0, 0xEF};
        uint16_t sum = 0;
        for (size_t index = 1; index <= 6; ++index) sum += packet[index];
        const uint16_t checksum = static_cast<uint16_t>(0 - sum);
        packet[7] = checksum >> 8;
        packet[8] = checksum & 0xFF;
        mp3.write(packet, sizeof(packet));
    }

    const char *trackName(uint16_t track) {
        switch (track) {
            case AUDIO_ACCESS_GRANTED: return "access granted";
            case AUDIO_ACCESS_DENIED: return "access denied";
            case AUDIO_NOT_REGISTERED: return "not registered";
            case AUDIO_OUTSIDE_SCHEDULE: return "outside schedule";
            case AUDIO_REMINDER: return "15-minute reminder";
            case AUDIO_SCHEDULE_EXPIRED: return "schedule expired";
            case AUDIO_OVERRIDE_APPROVED: return "override approved";
            case AUDIO_ROOM_LOCKED: return "room locked";
            case AUDIO_DOOR_LOCKED: return "door locked";
            case AUDIO_DOOR_UNLOCK: return "door unlock";
            case AUDIO_EXIT_VERIFIED: return "exit RFID verified";
            case AUDIO_EMERGENCY_CARD: return "emergency card accepted";
            case AUDIO_OFFLINE: return "system offline";
            case AUDIO_SESSION_ENDED: return "schedule ended, lock the door";
            case AUDIO_ENROLL_START: return "enrollment started";
            case AUDIO_ENROLL_FIRST_DONE: return "enrollment first scan done";
            case AUDIO_ENROLL_SAME_AGAIN: return "enrollment same finger again";
            case AUDIO_ENROLL_SECOND_DONE: return "enrollment second scan done";
            case AUDIO_ENROLL_VERIFY: return "enrollment final verification";
            case AUDIO_ENROLL_SUCCESS: return "enrollment successful";
            case AUDIO_ENROLL_FAILED: return "enrollment failed";
            case AUDIO_ENROLL_CANCELLED: return "enrollment cancelled";
            case AUDIO_OFFLINE_ENTRY_SAVED: return "offline: entry saved";
            case AUDIO_CONNECTION_LOST: return "connection lost";
            case AUDIO_OVERRIDE_CARD_SCAN: return "override card: scan fingerprint";
            case AUDIO_OVERRIDE_CARD_GRANTED: return "override card: access granted";
            case AUDIO_OVERRIDE_CARD_RETRY: return "override card: finger not recognized, try again";
            case AUDIO_OVERRIDE_CARD_CANCELLED: return "override card: cancelled";
            case AUDIO_OVERRIDE_CARD_REFUSED: return "override card: account not allowed";
            default: return "unknown";
        }
    }

    // Every prompt is logged, so a repeating sound can be identified on Serial.
    void playAudio(uint16_t track) {
        Serial.printf("[AUDIO] Playing %04u.mp3 (%s)\n", static_cast<unsigned>(track), trackName(track));
        mp3Command(0x12, track);
    }
}

void initDoorHardware() {
    // ESP32 core 3.x ignores digitalWrite before pinMode; latch the idle level
    // directly, with a pull toward idle so no relay switches on during boot.
    const uint8_t pins[] = {DOOR_RELAY_PIN, DOOR_UNUSED_RELAY_PIN};
    for (uint8_t pin : pins) {
        gpio_set_pull_mode(static_cast<gpio_num_t>(pin), DOOR_RELAY_IDLE_LEVEL == HIGH ? GPIO_PULLUP_ONLY : GPIO_PULLDOWN_ONLY);
        gpio_set_level(static_cast<gpio_num_t>(pin), DOOR_RELAY_IDLE_LEVEL);
        pinMode(pin, OUTPUT);
        digitalWrite(pin, DOOR_RELAY_IDLE_LEVEL);
    }
    pinMode(TOUCH_PIN, INPUT);
    previousTouch = digitalRead(TOUCH_PIN) == TOUCH_ACTIVE_LEVEL;
    attachInterrupt(digitalPinToInterrupt(TOUCH_PIN), onTouchEdge, TOUCH_ACTIVE_LEVEL == HIGH ? RISING : FALLING);
    unlocked = false;
    exitAuthorized = false;

    // A restart must never lock an open door: re-energize the solenoid right
    // away if the door was unlocked before the restart.
    doorStoreReady = doorStore.begin("door", false);
    restoredUnlocked = doorStoreReady && doorStore.getBool("unlocked", false);
    if (restoredUnlocked) {
        digitalWrite(DOOR_RELAY_PIN, DOOR_RELAY_ACTIVE_LEVEL);
        unlocked = true;
    }
}

bool doorWasRestoredUnlocked() { return restoredUnlocked; }

bool relayPinIsActive() { return digitalRead(DOOR_RELAY_PIN) == DOOR_RELAY_ACTIVE_LEVEL; }

void saveUnlockSlot(uint16_t slot) {
    if (doorStoreReady && doorStore.getUShort("slot", 0) != slot) doorStore.putUShort("slot", slot);
}

uint16_t restoredUnlockSlot() { return doorStoreReady ? doorStore.getUShort("slot", 0) : 0; }

void saveUnlockUser(uint32_t userId) {
    if (doorStoreReady && doorStore.getULong("user", 0) != userId) doorStore.putULong("user", userId);
}

uint32_t restoredUnlockUser() { return doorStoreReady ? doorStore.getULong("user", 0) : 0; }

uint32_t rtcSeconds() { return rtcReady ? rtc.now().unixtime() : 0; }

void saveReminderAt(uint32_t rtcAt) {
    if (doorStoreReady && doorStore.getULong("remind", 0) != rtcAt) doorStore.putULong("remind", rtcAt);
}

uint32_t restoredReminderAt() { return doorStoreReady ? doorStore.getULong("remind", 0) : 0; }

namespace {
    // "rtcok" in NVS: the DS3231 was set to UTC by syncRtcFromClock() and has
    // not lost power since. Cleared when the DS3231 reports a power loss.
    bool rtcTrusted = false;
    unsigned long lastRtcSyncAt = 0;
    constexpr unsigned long RTC_SYNC_INTERVAL_MS = 60000UL;
    constexpr uint32_t RTC_VALID_AFTER = 1700000000UL;
}

void syncRtcFromClock() {
    if (!rtcReady || (lastRtcSyncAt != 0 && millis() - lastRtcSyncAt < RTC_SYNC_INTERVAL_MS)) return;
    const time_t system = time(nullptr);
    if (system < static_cast<time_t>(RTC_VALID_AFTER)) return;
    lastRtcSyncAt = millis();
    const uint32_t rtcNow = rtc.now().unixtime();
    const long drift = static_cast<long>(rtcNow) - static_cast<long>(system);
    if (drift > 2 || drift < -2) {
        rtc.adjust(DateTime(static_cast<uint32_t>(system)));
        Serial.print("[RTC] Set from the internet / backend clock (was off by ");
        Serial.print(drift);
        Serial.println(" s).");
    }
    if (!rtcTrusted) {
        rtcTrusted = true;
        if (doorStoreReady) doorStore.putBool("rtcok", true);
    }
}

uint32_t trustedRtcSeconds() {
    if (!rtcReady || !rtcTrusted) return 0;
    const uint32_t now = rtc.now().unixtime();
    return now >= RTC_VALID_AFTER ? now : 0;
}

void initDoorFeedback() {
    Wire.begin(RTC_SDA_PIN, RTC_SCL_PIN);
    rtcReady = rtc.begin();
    rtcTrusted = rtcReady && doorStoreReady && doorStore.getBool("rtcok", false);
    if (!rtcReady) Serial.println("RTC unavailable; offline schedules need internet time after each restart.");
    else if (rtc.lostPower()) {
        Serial.println("RTC lost power (check its battery). It is set again once internet time is known.");
        rtcTrusted = false;
        if (doorStoreReady) doorStore.putBool("rtcok", false);
    }
    mp3.begin(DFPLAYER_BAUDRATE, SERIAL_8N1, DFPLAYER_RX_PIN, DFPLAYER_TX_PIN);
    delay(700);
    audioReady = true;
    mp3Command(0x06, DFPLAYER_VOLUME);
}

void printDeviceTime() {
    if (!rtcReady) { Serial.print("[RTC unavailable] "); return; }
    const DateTime now = rtc.now();
    char text[25];
    snprintf(text, sizeof(text), "%04d-%02d-%02d %02d:%02d:%02d ",
        now.year(), now.month(), now.day(), now.hour(), now.minute(), now.second());
    Serial.print(text);
}

void openDoorRelay(uint16_t track) {
    digitalWrite(DOOR_UNUSED_RELAY_PIN, DOOR_RELAY_IDLE_LEVEL);
    if (unlocked) return;
    digitalWrite(DOOR_RELAY_PIN, DOOR_RELAY_ACTIVE_LEVEL);
    unlocked = true;
    saveUnlocked(true);
    logRelay("UNLOCK");
    fingerprintExitTouchPending = false;
    queueDoorStatus(true);
    exitAuthorized = false;
    printDeviceTime();
    Serial.println("[DOOR] UNLOCKED. Touch alone never locks. To lock: scan an exit card inside, then touch; or touch, then scan the finger that unlocked.");
    playAudio(track);
}

void lockDoorRelay(uint16_t track) {
    digitalWrite(DOOR_RELAY_PIN, DOOR_RELAY_IDLE_LEVEL);
    digitalWrite(DOOR_UNUSED_RELAY_PIN, DOOR_RELAY_IDLE_LEVEL);
    const bool wasUnlocked = unlocked;
    unlocked = false;
    saveUnlocked(false);
    if (wasUnlocked) logRelay("LOCK");
    exitAuthorized = false;
    fingerprintExitTouchPending = false;
    if (wasUnlocked) {
        queueDoorStatus(false);
        printDeviceTime();
        Serial.println("[DOOR] LOCKED");
        playAudio(track);
    }
}

void authorizeExit() {
    if (!unlocked || exitAuthorized) return;
    exitAuthorized = true;
    touchEdgeLatched = false; // Only a touch AFTER the valid exit card may lock.
    Serial.println("[EXIT] Registered card verified. Touch GPIO18 to LOCK.");
}

void updateDoorHardware() {
    digitalWrite(DOOR_UNUSED_RELAY_PIN, DOOR_RELAY_IDLE_LEVEL);
    const bool pressed = digitalRead(TOUCH_PIN) == TOUCH_ACTIVE_LEVEL;
    const bool latchedTap = touchEdgeLatched && unlocked && exitAuthorized;
    touchEdgeLatched = false;
    if (((pressed && !previousTouch) || latchedTap) && millis() - lastTouchAt >= TOUCH_DEBOUNCE_MS) {
        lastTouchAt = millis();
        if (unlocked && exitAuthorized) lockDoorRelay(AUDIO_ROOM_LOCKED);
        else if (unlocked) {
            fingerprintExitTouchPending = true;
            Serial.println("[TOUCH] Fingerprint exit armed. Scan your finger to record the exit and lock the door.");
        } else if (millis() - lastLockedTouchMsgAt >= LOCKED_TOUCH_MSG_COOLDOWN_MS) {
            lastLockedTouchMsgAt = millis();
            Serial.println("[TOUCH] Door is locked. Faculty: scan your finger to enter. Students: tap the entrance card.");
        }
    }
    previousTouch = pressed;
}

void playTrack(uint16_t track) { playAudio(track); }
void playDeniedFeedback(uint16_t track) { playAudio(track); }
bool isDoorUnlocked() { return unlocked; }
bool isExitAuthorized() { return exitAuthorized; }
bool consumeFingerprintExitTouch() {
    const bool accepted = fingerprintExitTouchPending && unlocked && !exitAuthorized;
    fingerprintExitTouchPending = false;
    return accepted;
}
