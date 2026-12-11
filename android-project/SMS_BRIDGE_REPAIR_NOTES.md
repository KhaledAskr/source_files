# SMS Bridge repair — 2026-12-11

## Changes
- Added `FOREGROUND_SERVICE_DATA_SYNC`, required for the declared `dataSync` foreground service on Android 14+.
- Added an Android settings screen to edit the HTTPS platform base URL and the queued-message retry interval (10–3600 seconds).
- Added a connection test using the existing authenticated heartbeat endpoint.
- Added runtime notification permission request on Android 13+.
- Fixed repeated `onStartCommand` calls creating additional HandlerThreads and duplicate retry loops.
- The retry interval is read from preferences dynamically.

## Important architecture note
The phone does not poll pending students. The existing platform backend performs payment matching immediately when an SMS is ingested (`POST /api/sms-bridge/ingest`). The configurable interval controls retrying locally queued SMS messages after network/server failures. This avoids needless polling and keeps payment matching on the server.

## Validation still required
Build and install the Android app on the target handset, grant SMS and notification permissions, disable battery optimization for the bridge if the handset vendor aggressively restricts background work, and test with a real wallet deposit SMS. The supplied release APK is not replaced by this source patch; a newly signed APK must be built from the updated Android project.
