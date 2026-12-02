#ifndef COMBINED_DOOR_CONFIG_H
#define COMBINED_DOOR_CONFIG_H

#if __has_include("Secrets.h")
#include "Secrets.h"
#else
#error "Missing Secrets.h: copy Secrets.example.h to Secrets.h in this sketch folder and fill in the values."
#endif

// Match these to the backend and the ESP32's network before uploading.
#define WIFI_SSID "ESP32_HOTSPOT"
#define WIFI_PASSWORD SECRET_WIFI_PASSWORD
// Deployed backend (HTTPS). The ESP32 reaches it through the hotspot's internet.
// For a backend on this PC instead, use "http://192.168.137.1:8000".
#define SERVER_URL "https://entrivo-backend-production.up.railway.app"
#define ENROLLMENT_DEVICE_ID 1
// Set the SAME private value in backend/.env as DOOR_DEVICE_TOKEN.
#define DOOR_DEVICE_TOKEN SECRET_DOOR_DEVICE_TOKEN

// Requests reuse one open TLS connection (BackendClient.cpp), so a job check
// costs a few hundred ms instead of a 1-3 s handshake and can run every 2 s.
#define ENROLLMENT_POLL_INTERVAL_MS 2000UL
#define WIFI_RETRY_INTERVAL_MS 10000UL
#define SENSOR_RETRY_INTERVAL_MS 5000UL
#define ACCESS_SCAN_INTERVAL_MS 180UL
// Cloud requests over HTTPS need more time than the local backend did.
#define HTTP_CONNECT_TIMEOUT_MS 5000
#define HTTP_READ_TIMEOUT_MS 6000

// Exact wiring from the original working hardware test (Fully_working_codeproplus.ino, now only in git history).
#define FP_UART_INDEX 1
#define FP_RX_PIN 32
#define FP_TX_PIN 33
#define FP_BAUDRATE 57600
#define RFID_ENTRANCE_RX_PIN 16
#define RFID_EXIT_RX_PIN 27
#define RFID_BAUDRATE 9600
#define RFID_LISTEN_WINDOW_MS 650UL
#define RFID_COOLDOWN_MS 1800UL
#define DFPLAYER_UART_INDEX 2
#define DFPLAYER_RX_PIN 25
#define DFPLAYER_TX_PIN 26
#define DFPLAYER_BAUDRATE 9600
#define RTC_SDA_PIN 19
#define RTC_SCL_PIN 21
#define TOUCH_PIN 18
#define TOUCH_ACTIVE_LEVEL HIGH
#define TOUCH_DEBOUNCE_MS 300UL
#define FINGERPRINT_EXIT_WINDOW_MS 15000UL
// Override Access Card: after the card is tapped at the entrance, a
// fingerprint must follow within this time, with at most this many tries.
#define OVERRIDE_CARD_FINGER_WINDOW_MS 15000UL
#define OVERRIDE_CARD_MAX_TRIES 3

// Built-in emergency access cards: work online AND when the backend cannot be
// reached (WiFi down, backend or database offline). Same process as any card:
// the entrance reader unlocks; the exit reader (unlocking a locked door) arms
// touch-to-lock, then touch locks. Online, the controller flags the card to the
// backend, which always grants it as an emergency card (no Railway setting
// needed) and logs it under its name; offline uses are saved and logged later.
// The controller also sends this list with each status report, so a card
// removed here stops working online too.
//
// The cards are in Secrets.h (git-ignored: a card UID opens the door):
//   #define SECRET_OFFLINE_ACCESS_CARDS { {"0A1B2C3D4E", "Master Card"}, ... }
// Each UID is 10 hex digits; the name is shown in the portal's logs. Older
// Secrets.h files with one SECRET_OFFLINE_ACCESS_CARD_UID still work.
#include <string.h>
#include <strings.h>
struct BuiltInCard { const char *uid; const char *name; };
#if defined(SECRET_OFFLINE_ACCESS_CARDS)
static constexpr BuiltInCard BUILT_IN_CARDS[] = SECRET_OFFLINE_ACCESS_CARDS;
#elif defined(SECRET_OFFLINE_ACCESS_CARD_NAME)
static constexpr BuiltInCard BUILT_IN_CARDS[] = { {SECRET_OFFLINE_ACCESS_CARD_UID, SECRET_OFFLINE_ACCESS_CARD_NAME} };
#else
static constexpr BuiltInCard BUILT_IN_CARDS[] = { {SECRET_OFFLINE_ACCESS_CARD_UID, "Emergency card"} };
#endif
static constexpr size_t BUILT_IN_CARD_COUNT = sizeof(BUILT_IN_CARDS) / sizeof(BUILT_IN_CARDS[0]);
static_assert(BUILT_IN_CARD_COUNT <= 8, "At most 8 built-in emergency cards.");

// "" (a disabled card) or exactly 10 hex digits, with a name.
constexpr bool builtInCardIsValid(const BuiltInCard &card) {
    if (card.name == nullptr || card.name[0] == '\0' || card.uid == nullptr) return false;
    size_t length = 0;
    for (; card.uid[length] != '\0'; length++) {
        const char c = card.uid[length];
        if (!((c >= '0' && c <= '9') || (c >= 'A' && c <= 'F') || (c >= 'a' && c <= 'f'))) return false;
    }
    return length == 0 || length == 10;
}
constexpr bool builtInCardsAreValid(size_t index = 0) {
    return index >= BUILT_IN_CARD_COUNT
        || (builtInCardIsValid(BUILT_IN_CARDS[index]) && builtInCardsAreValid(index + 1));
}
static_assert(builtInCardsAreValid(), "Each built-in card in Secrets.h needs a 10-hex-digit UID and a name.");

// The built-in card's name, or nullptr when this UID is not a built-in card.
inline const char *builtInCardName(const char *uid) {
    if (uid == nullptr || strlen(uid) != 10) return nullptr;
    for (const BuiltInCard &card : BUILT_IN_CARDS) {
        if (strlen(card.uid) == 10 && strcasecmp(card.uid, uid) == 0) return card.name;
    }
    return nullptr;
}

// IN2 controls the solenoid; IN1 is held OFF. No automatic locking timer.
// Confirmed on the door: HIGH energizes the relay and opens the solenoid.
#define DOOR_RELAY_PIN 17
#define DOOR_UNUSED_RELAY_PIN 4
#define DOOR_RELAY_ACTIVE_LEVEL HIGH
#define DOOR_RELAY_IDLE_LEVEL LOW

// The 15-minute reminder (0005.mp3) plays twice. The second play starts this
// long after the first; set it to the length of 0005.mp3 plus about 2 s.
#define REMINDER_REPEAT_DELAY_MS 12000UL

// Speaker volume of the DFPlayer, 0-30 (30 = loudest). Set once at startup.
#define DFPLAYER_VOLUME 26
static_assert(DFPLAYER_VOLUME >= 0 && DFPLAYER_VOLUME <= 30, "DFPlayer volume must be 0-30.");

#endif
