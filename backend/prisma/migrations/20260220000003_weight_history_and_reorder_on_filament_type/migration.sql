-- Add reorderThreshold_g to filament_types, migrating data from spools
ALTER TABLE "filament_types" ADD COLUMN "reorderThreshold_g" DOUBLE PRECISION;

-- Migrate the maximum per-spool threshold to the filament type
UPDATE "filament_types" ft
SET "reorderThreshold_g" = (
  SELECT MAX(s."reorderThreshold_g")
  FROM "spools" s
  WHERE s."filamentTypeId" = ft."filamentTypeId"
    AND s."reorderThreshold_g" IS NOT NULL
);

-- Drop reorderThreshold_g from spools
ALTER TABLE "spools" DROP COLUMN IF EXISTS "reorderThreshold_g";

-- Create weight_history table
CREATE TABLE "weight_history" (
  "id"         TEXT              NOT NULL,
  "spoolId"    TEXT              NOT NULL,
  "weight_g"   DOUBLE PRECISION  NOT NULL,
  "source"     TEXT              NOT NULL DEFAULT 'manual',
  "recordedAt" TIMESTAMP(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "weight_history_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "weight_history_spoolId_fkey"
    FOREIGN KEY ("spoolId") REFERENCES "spools"("spoolId")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "weight_history_spoolId_recordedAt_idx" ON "weight_history"("spoolId", "recordedAt");
