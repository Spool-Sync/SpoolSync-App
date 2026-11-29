-- Per-device credential for ESP32 scale reports (GHSA-q98x-fr9q-8j9h).
-- Only the SHA-256 of the dev_… token is stored; the raw token is shown once.
-- IF NOT EXISTS because CI's db push can add the column before this migration runs.
ALTER TABLE "esp32_devices" ADD COLUMN IF NOT EXISTS "deviceTokenHash" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "esp32_devices_deviceTokenHash_key" ON "esp32_devices"("deviceTokenHash");
