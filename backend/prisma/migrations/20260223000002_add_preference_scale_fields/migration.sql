-- Add defaultScaleId (nullable FK to spool_holders) and autoOpenOnScale toggle
-- to user_preferences so users can configure a preferred scale for auto-open.

ALTER TABLE "user_preferences"
  ADD COLUMN IF NOT EXISTS "defaultScaleId" TEXT,
  ADD COLUMN IF NOT EXISTS "autoOpenOnScale" BOOLEAN NOT NULL DEFAULT true;
