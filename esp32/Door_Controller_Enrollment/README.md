# Combined door controller and fingerprint enrollment

Open `Door_Controller_Enrollment.ino` in Arduino IDE. This sketch uses one R307S
for enrollment, database template imports, and entry verification. Entrance RFID
can also unlock the door. Both methods verify the registered account through the
backend before granting entry. Scheduling and overrides are deferred in this
sketch's dedicated verification endpoint.

The wiring and latched door behavior follow the original working hardware test
(`Fully_working_codeproplus.ino`, removed from the repository; it is still in the
git history). Its local Preferences test allowlist is not used. Existing sensor
templates are preserved.

## Configure and upload

1. Select **ESP32 Dev Module** (`esp32:esp32:esp32`). The sketch was built with
   ESP32 core 3.3.12. Required libraries: Adafruit Fingerprint Sensor Library,
   ArduinoJson, EspSoftwareSerial, RTClib, and Adafruit BusIO. WiFi, HTTPClient,
   Wire, and mbedTLS come with the ESP32 core.
2. Copy `Secrets.example.h` to `Secrets.h` (git-ignored, never commit it) and
   set the WiFi password, `SECRET_DOOR_DEVICE_TOKEN` and the emergency card.
   Edit `Config.h`: set `WIFI_SSID`, `SERVER_URL`, and
   `ENROLLMENT_DEVICE_ID`. The URL must be reachable from the ESP32; `localhost`
   on the board cannot reach the computer's backend. Sensor A normally uses ID 1.
3. Generate a private device token, put it in `DOOR_DEVICE_TOKEN` in `Config.h`,
   and set the same exact value in the backend's ignored `backend/.env`:

   ```dotenv
   DOOR_DEVICE_TOKEN=your-private-device-token
   ```

   The default firmware token is empty, so entry is denied until configured.
   Restart the backend after changing its environment. Keep a shared token
   private. The existing HTTP URL is intended for the trusted local test network.
4. Keep **only this board** polling the configured enrollment device ID so no
   other board competes to claim the same enrollment/import jobs.
5. Upload to the board wired below and open Serial Monitor at **115200 baud**.
   `M` prints status, `T` prints RTC time, and `L` locks the door. There is no
   serial command to bypass database verification and unlock it.

The main sketch explicitly includes `Wire.h` and `RTClib.h` so Arduino IDE keeps
the RTC dependencies when reusing compiled `.cpp` files. If an older cached build
reports undefined references to `Wire`, `TwoWire`, or `RTC_DS3231`, reload this
updated sketch before verifying again. These libraries are needed at build time
even when no RTC is connected.

## Wiring from the working hardware test

Directions below refer to ESP32 pins. Keep the tested power supply, common
ground, relay contact wiring, and peripheral voltage arrangements.

| Connection | ESP32 GPIO / behavior |
| --- | --- |
| R307S TX to ESP32 RX | 32, hardware UART1, 57600 baud |
| R307S RX from ESP32 TX | 33, hardware UART1 |
| Entrance RDM6300 TX | 16, software serial, 9600 baud |
| Exit RDM6300 TX | 27, software serial, 9600 baud |
| DFPlayer TX to ESP32 RX | 25, hardware UART2, 9600 baud |
| DFPlayer RX from ESP32 TX | 26, hardware UART2 |
| DS3231 SDA / SCL | 19 / 21 |
| TTP223 output | 18, active HIGH |
| Relay IN2 (solenoid control) | **17: HIGH unlocks; LOW locks** |
| Relay IN1 (unused) | **4: held LOW** |

GPIO17 is the actual lock output in the reference's `setDoor()` function.
The reference's separate `DOOR_RELAY_PIN = 4` constant does not describe that
function's output. This sketch drives GPIO17 and keeps GPIO4 idle.

## Door operation

1. A recognized fingerprint or registered entrance RFID requests an access
   decision from `POST /api/door/verify_access.php`, using `X-Device-Token`.
   **Entry** needs a registered credential, an active account, and the role's
   schedule rule: faculty/staff a current REGULAR or approved OVERRIDE schedule,
   students an approved OVERRIDE only, admin/super admin none (permanent
   override). Users can go in and out repeatedly while the schedule lasts;
   entrance scans on an already-open door are checked and logged too.
2. An explicit boolean grant energizes relay IN2 and leaves the door **unlocked**.
   There is no automatic relock timer, matching the working hardware test.
3. Scan a registered card on the **exit** reader (inside the room). The backend
   records the exit and arms touch-to-lock. Touch GPIO18 to lock. Touch alone
   does not lock. **Exit is never refused for a schedule reason.** An exit after
   the schedule end is logged as EXTENDED access.
   Or touch first, then scan a fingerprint within 15 s: after a fingerprint
   entry only that same finger locks; after a card entry only a finger of the
   user who unlocked (the backend refuses anyone else, `wrong_user`). The
   unlocking user is kept in NVS across restarts and cleared when the door locks.
4. **Locked in:** if the door was locked with a user inside, the inside exit
   reader (or, for a user who entered and has not exited, the inside
   fingerprint sensor) unlocks the door only to let them out and arms
   touch-to-lock. After the schedule ends this is exit only: nobody can enter
   again, and the outside entrance reader never opens the door.
5. Once exit is authorized, network requests and sensor work stop until touch
   locks the door. Enrollment and imports only run while locked.

Voice prompts are the DFPlayer files `/MP3/0001.mp3` to `0029.mp3`, at volume `DFPLAYER_VOLUME` (Config.h, 26; 30 = loudest):

| Track | Plays when |
|---|---|
| 0001 | Access granted |
| 0002 | Access denied (no more specific reason) |
| 0003 | Credentials not registered |
| 0004 | Outside the schedule (not started, or no schedule) |
| 0005 | 15 minutes remain in the session |
| 0006 | Schedule expired: a new entry is refused (people inside may still exit) |
| 0007 | Override access approved |
| 0008 | Room locked by the leaving user |
| 0009 | "Door is now locked": the door is locked by the controller itself (Serial `L`, or before an enrollment or import job starts), not by the leaving user |
| 0010 | Door unlock (relay test and exit-only unlock) |
| 0011 | Exit card verified (online, including the emergency card): touch the sensor to lock |
| 0012 | Emergency card accepted at the EXIT reader while offline: touch the sensor to lock |
| 0013 | The backend does not answer: use the emergency access card |
| 0014 | The schedule ended and the door is still unlocked: lock the door before leaving |
| 0015 | Enrollment started: place the finger |
| 0016 | Enrollment: first scan complete, remove the finger |
| 0017 | Enrollment: place the same finger again |
| 0018 | Enrollment: second scan complete, remove the finger |
| 0019 | Enrollment: re-scan the same finger for the final verification |
| 0020 | Enrollment succeeded (third scan matched the stored slot) |
| 0021 | Enrollment failed: the scans did not match |
| 0022 | Enrollment cancelled |
| 0023 | Not used any more: an entry let in offline now plays 0001 (or the override track) like online. Keep the file on the SD card. |
| 0024 | Once per outage, 60 s after the backend stops answering: "Attention: the door system has lost its connection. Door access is limited until it returns. Entries and exits are still saved." |
| 0025 | Override Access Card tapped at the entrance: "Override card detected. Please scan your fingerprint." |
| 0026 | Override card + fingerprint accepted: "Identity verified. Override access granted. Door unlocked." |
| 0027 | Override card: the finger was not recognized, tries left: "Fingerprint not recognized. Please try again." |
| 0028 | Override card: 15 s passed, or 3 unrecognized tries: "Override cancelled. Please tap the card again." |
| 0029 | Override card: the finger's owner is not allowed (a student, an admin, or not on the card's list): "This account is not allowed to use the override card." |

Override Access Cards are registered by a Super Admin in Settings > Override
cards. Tap the card at the entrance reader, then scan a fingerprint within 15 s
(`OVERRIDE_CARD_FINGER_WINDOW_MS`, up to `OVERRIDE_CARD_MAX_TRIES` tries). The
card proves permission and the finger says who: faculty and staff only, at any
time, without a schedule. Online the backend decides; offline the saved
schedule copy does (type 3 records), and the entry is uploaded later. Every
attempt is logged with method Override, the card UID, and the finger's owner.

The 0014 prompt runs on a `millis()` countdown armed at each granted entry (the
latest schedule end wins) and is cancelled when the door is locked; it is not
restored after a restart. RTC time is printed locally; backend time supplies
access log timestamps. Missing RTC or fingerprint hardware does not disable RFID
verification.

Every new credential decision requires a reachable backend and an active,
approved account with completed setup. RFID cards must be uniquely registered,
active, and linked to that account. The one offline exception is the built-in
emergency cards in `Secrets.h` (`SECRET_OFFLINE_ACCESS_CARDS`, up to 8, each
`{"UID", "Name"}`; all open the door for entry and exit): only when the backend
cannot be reached (no answer at all, not a refusal), they are accepted locally.
The controller sends this list with each status report, so a card removed from
`Secrets.h` stops working online as well once the new firmware is uploaded. Its offline
entries, like offline exits, are saved on the controller (NVS, up to 50) and
added to the access log as IN when the backend is reachable again.

The exit reader lets any card out, online or offline, and logs it by UID. An
emergency card (a `Secrets.h` card, or any UID in the backend's
`DOOR_EMERGENCY_RFID_UIDS`, which the backend flags as `emergency_card`) only
opens the door at the exit reader and, like any exit card, arms touch-only
locking: touching the sensor locks the door, with no fingerprint step. The exit
is logged by the card UID.

Every exit reaches the access log. Each exit request carries a 32-hex
`event_id`; an exit allowed offline (exit reader, same-finger lock, emergency
card) is saved in NVS (`exitq`, up to 50, kept through restarts) and uploaded
with `offline_exit: true` every 3 s once the backend answers. The backend logs
it as a granted OUT at the time it happened and records the `event_id` in
`door_event_log`, so a retried upload or an exit already logged online is
never written twice. After a restart the exact time is known only while the
RTC is running; otherwise the upload time is used.

Nobody is trapped by an outage. With no backend answer, any card on the inside
**exit** reader unlocks a locked door and arms touch-to-lock, because registered
cards cannot be checked offline; it never allows entry. Touch-to-lock itself
needs no network. After a fingerprint entry, touch then the same finger also
locks offline. Entry offline is decided by the saved schedules (below).
A failed request cannot unlock the door or arm exit. A connection loss after
unlock leaves the existing latched state intact; serial `L` can lock locally.

## Offline schedules

While online, the controller keeps a copy of who may enter today and the next
7 days (`/api/door_access_cache.php`, built by the backend's
`DoorAccessCacheService.php`). Each locked door status reply carries
`access_cache_version`; when it differs from the saved copy, the controller
downloads the new one while the door is locked and idle (within one or two
heartbeats of a change in the portal, since any portal change clears the
backend's cached version). The copy holds only credentials that would pass
every live entry check except the schedule, and their approved windows:
students their overrides, faculty and staff their regular and override
schedules; admins and emergency cards enter at any time.

Storage: the copy is written raw to the `spiffs` data partition of the default
**ESP32 Dev Module** partition scheme (1.375 MB, otherwise unused), in two
64 KB slots so a failed download never replaces the good copy. It is CRC-checked
before use and read in small parts (no file system, about 2 KB of RAM). A
partition scheme without a SPIFFS/data partition turns the feature off.

When the backend gives no answer, an entrance card or entry finger is checked
against the copy with the controller's clock: internet or backend time, else
the DS3231, which the firmware keeps on UTC (`syncRtcFromClock`) and trusts only
after setting it and while it keeps power. Inside a window the door opens, the
normal prompts and the 15-minute reminder play, and the entry is uploaded later
(linked to its schedule, with the Offline tag). Outside a window it plays the
same refusal as online (outside schedule, schedule expired, not registered).
Scheduling **Off** lets every listed credential in.

With no usable copy (none yet, past its last day, or no trusted clock), the
older rules apply: with scheduling Auto or Off an enrolled finger may enter,
with On only the emergency card. `AccessCacheSelfTest.cpp` checks the format and
the decisions at compile time against a copy generated by
`backend/tests/door_access_cache_test.php`. Serial `M` shows the saved copy.

## Enroll or import on this same sensor

Use **Fingerprint (Direct)** at `/super-admin/fingerprint-direct` or
`/admin/fingerprint-direct`. Select the same enrollment device ID as `Config.h`.

- For a new fingerprint, follow the two capture prompts and final fresh-scan
  verification. The board checks an empty destination before capture, then uses
  native `RegModel -> Store(buffer 1)` with no template transfer, metadata query,
  or HTTP between those commands. It loads the stored slot into buffer 1 and
  downloads the flash read-back. Uniform data fails enrollment. Removing and
  rescanning the same finger must identify the reserved slot with positive sensor
  confidence. A second flash read after that scan must match the first read
  byte-for-byte before the backup is staged in MySQL and the final scan begins.
- For a saved database fingerprint, use **Import from database**, find the
  employee, select a saved finger, and import. The board validates the backup,
  stores it, and checks its read-back SHA-256 before reporting completion.
- A database record alone cannot match a live finger. Its template must be
  enrolled or imported onto this physical R307S. Each entry match sends the
  actual sensor template's SHA-256 as well as its slot; the backend requires
  that hash to match the saved backup and a completed enrollment/import proof.
  Old hardware-test templates cannot gain entry just by sharing a slot number.
- Enrollment/import pauses access scanning. Remove your finger afterward.
  A lost completion response retries the same proof for up to three minutes;
  check the web job status if confirmation is rejected or times out. A failed
  confirmation reports a job failure when the backend still permits that state
  change; completed and cancelled jobs retain their backend state.
- Existing occupied slots are never erased or overwritten with different data.
  An occupied reservation requests a fresh recovery probe. A match to that exact
  slot continues with a second matching capture and final fresh verification,
  without writing flash. If the probe has no match,
  the board reads the sensor's full occupied-slot index and asks the backend to
  reserve an empty slot that is also free of database mappings and reservations.
  Completion uses the replacement slot. The board checks the empty destination
  before requesting the actual enrollment capture pair, and preserves the
  original occupied slot throughout.
  A match to a different slot stops enrollment with that slot number so an
  existing finger cannot silently be duplicated into another account. Sensor
  communication errors also stop enrollment. Import can reuse a slot when its
  existing template matches the selected backup exactly.

The web module retains its three-minute transaction timeout and its cancel,
retry, and one-minute form reset behavior. This sketch does not alter those UI
timers. The three-minute firmware confirmation limit is separate from finger
capture prompts (30 seconds per scan, 30 seconds to remove the finger).
If the first-scan library check is unclear, the screen asks you to lift the
finger completely before repeating scan 1. Wait for the placement prompt
before touching Sensor A again. If page-window Search repeatedly returns
`0x17`, the controller checks occupied slots with `LoadChar` and `Match`.
Capture the `[FP] Search` and `[FP] Match occupied slot` lines if that check
also fails.

Completion sends a device-authenticated `verification` object containing
`fresh_scan_verified`, `stored_slot`, `matched_slot`, the sensor's positive
`confidence`, `template_bytes`, and the lowercase `template_sha256` of the
checked flash data. No accuracy threshold is invented. Success requires the
backend to return the matching completed job/device/slot and the same persisted
verification fields with `verified_at`. A generic success response, malformed
reply, or mismatched proof remains unconfirmed and retries the exact saved
payload without another capture or sensor write. Update the backend and firmware
together; compilation does not update a board that is already flashed.

If enrollment fails while downloading the template, the sensor may already have
saved that finger. Upload the updated sketch, choose **Retry** on the failed job,
and complete the two matching captures. Then remove the finger and perform the
required fresh final verification scan. Recovery requires a match to that job's
reserved slot and preserves its existing stored template.

If an older sketch reports that the occupied reserved slot could not be confirmed,
upload this sketch after updating the backend, then choose **Retry**. A new finger
will automatically move past sensor-only templates left from earlier tests or
incomplete enrollments. No sensor memory reset or manual database slot edit is
needed. If the finger already matches another slot, the message identifies that
slot; use a different finger or reconcile the existing fingerprint's mapping.

Template read-back validates packet checksums and waits for the sensor's END
packet before determining the complete template length. It supports 512, 768,
1024, and 1536 bytes, with a strict 1536-byte buffer limit. The
[GROW R307S specification](https://en.hzgrow.com/product/188.html) and
[June 2022 R307S manual](https://www.hubtronics.in/docs/R307S-fingerprint-module-user-manual.pdf)
specify 512-byte templates and 256-byte character files. The connected module is
identified as R307S, yet this installation has exported 768-byte backups with
nonuniform data beyond byte 512. That discrepancy remains unexplained; it does
not identify a different sensor or justify discarding bytes. Every byte is
retained, hashed, exported, and verified
on import. A stream is never truncated or padded to 512 bytes. A final packet
may contain the remaining data or be a separate empty END packet. A failed read
is retried up to three times without writing sensor memory. If it still fails,
the web error and Serial Monitor
`[TEMPLATE]` lines show the packet type, payload length, and byte count; include
those details when diagnosing the hardware transfer.

If enrollment reaches 95% and reports that the template exceeds 512 bytes,
update the backend and upload this updated sketch. Updating the web page alone
does not update the controller. Choose **Retry**, complete the two matching
captures, then remove the finger and perform the fresh final verification scan
to recover the stored template using the occupied-slot checks above.

If a previously completed enrollment is not recognized, upload this revision
before retrying enrollment or updating that finger in the web module. This
revision adds a required final verification gate; an older completed job does
not imply that gate passed. Progress 95 downloads the saved model, 96 requests
finger removal, 98 requests a fresh final scan, and 99 starts with
`Final verification passed` only after the standard full-capacity search returns
the reserved slot with positive confidence and the final flash comparison passes.
The firmware preserves every existing slot on failure.

Uniform data (all bytes equal, including `00` or `FF`) is rejected on flash
read-back and before importing a database backup. Template size and SHA-256 alone
do not prove usable data. Native enrollment follows the manual's buffer-2 flow:
checked RegModel immediately followed by checked Store, with no model transfer,
metadata, or HTTP in between. Store/Load diagnostics include buffer, slot, and
status. GenImg, GenChar, RegModel, Store, Load, and UpChar require complete
checksummed status ACKs. These checks distinguish a valid command rejection from
a malformed response.
Database import still uses DownChar. Some compatible modules omit its post-data
download ACK. If no byte arrives in
the bounded final-ACK window, restoration still requires an exact current-buffer
read-back before succeeding. A received negative, partial, or malformed ACK
fails the restoration. Import requires this verified buffer immediately before
Store; native enrollment does not use DownChar.

Startup logs show `[FP] Sensor capacity=...` and `[FP] Stored templates=...`.
Each placement searches the sensor library in page windows with opcode `0x04`
against character buffer 1. If the sensor returns the undefined status `0x17`,
the board reads the occupied-slot index, loads each stored template into buffer
2, and uses the documented `Match` command to compare it with the live scan in
buffer 1. An empty, verified index needs no comparisons. Search and Match
responses must pass header, address, packet type,
length, and checksum checks before their status is trusted. A successful ACK
must contain exactly five payload bytes: status, slot, and confidence. All
failed or malformed responses clear the previous match fields.

- `[FP] Search standard=0x09` means that capture did not match a stored template.
  Fully remove the finger before another scan.
- A validated Search status `0x17` remains visible in Serial Monitor. The R307S
  manual does not define it, and its cause is not established. The separate
  `Match` results determine whether occupied slots match; a failed index or
  Match check stops the job. A malformed packet is a host-side protocol failure
  (`0xFE`), with the specific error printed to Serial Monitor.
- An `image`, `image conversion`, or search communication error (`0x01`, `0xFE`,
  or `0xFF`) causes sensor reinitialization. Other sensor errors retain their
  actual status code. Invalid or stale match replies are rejected.

These diagnostics distinguish local sensor matching from backend authorization;
they do not assume that a particular sensor model or command caused the failure.

## Backend and validation

The new verification route uses `CombinedDoorAccessService.php` and the existing
enrollment/import endpoints. It records grants before returning permission to
the board. This route checks registered identities without schedules; the older
scheduled direct-access endpoint remains available for its existing workflow.

The accompanying backend regression tests use connection-local temporary tables:

```powershell
php backend/tests/combined_door_access_test.php
php backend/tests/direct_fingerprint_access_test.php
php backend/tests/fingerprint_empty_slot_reservation_test.php
php backend/tests/fingerprint_enrollment_pickup_timeout_test.php
```

Firmware compilation includes RDM6300 framing/checksum, standard-search, and
enrollment proof workflow tests. The proof tests cover native RegModel/Store
ordering, uniform and changed flash read-back, failed command ACKs, recovery
without writing, failed fresh verification, and completion receipts bound to the
exact job, device, slot, confidence, template length, and hash. Physical fingerprint
enrollment, RFID reads, relay polarity, and audio still need a test on your board
after configuration and upload.

Run these compile-time tests by clicking **Verify** in Arduino IDE with this
sketch open, or run from the repository root with Arduino CLI on your PATH:

```powershell
arduino-cli compile --fqbn esp32:esp32:esp32 esp32/Door_Controller_Enrollment
```

The sketch's `*SelfTest.cpp` files run their `static_assert` checks during
compilation. They cover all four template sizes and require matching buffer
read-back even when a final download ACK is absent; received negative, partial,
or malformed ACKs fail. Search fixtures cover valid matches and `0x09`/`0x17`,
wrong checksums/addresses/types/lengths, truncated frames, missing match fields,
and stale IDs. The literal no-match frame with checksum `0x0017` must report
status `0x09`. A failed assertion stops the build. Verification does
not upload firmware or change sensor memory.

## Live door status and Sensor Memory

The portal header displays this controller's reported lock state beside the
date and time. `DoorStatus.cpp` sends each lock/unlock at once and a heartbeat
every four seconds from the main loop. While touch-to-lock is armed it reports
every 15 s with short timeouts, and a tap during a report is latched.
The page and backend block Sensor Memory reads unless the controller has
confirmed a locked door within fifteen seconds. Unlocking cancels queued or
running reads for this controller. Install the additive door-status migration
and upload this revision; see [Sensor Memory setup](../../docs/sensor-memory.md).
