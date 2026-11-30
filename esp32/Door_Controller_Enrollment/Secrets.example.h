// Private values for this sketch. Secrets.h is git-ignored: never commit it.
// To set up: copy Secrets.example.h to Secrets.h and fill in the values.
#ifndef DOOR_CONTROLLER_ENROLLMENT_SECRETS_H
#define DOOR_CONTROLLER_ENROLLMENT_SECRETS_H

// WiFi password of WIFI_SSID.
#define SECRET_WIFI_PASSWORD "your-wifi-password"

// Must equal DOOR_DEVICE_TOKEN in the backend environment.
#define SECRET_DOOR_DEVICE_TOKEN "set-the-same-value-as-backend-DOOR_DEVICE_TOKEN"

// Built-in emergency cards: open the door (entry and exit), online and offline.
// Each is {"10 hex digit UID", "Name shown in the logs"}; up to 8. Leave the
// braces empty of cards ({ {"", "Emergency card"} }) to have none.
#define SECRET_OFFLINE_ACCESS_CARDS { \
    {"0A1B2C3D4E", "Master Card"}, \
}

#endif
