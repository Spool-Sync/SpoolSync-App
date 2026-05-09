-- AddColumn
ALTER TABLE "spool_holders" ADD COLUMN "slotIndex" INTEGER;

-- Backfill PRINTER holders: sort by parsed slot number from name (Slot N → N),
-- then by createdAt for ties, and assign sequential 0-based indices within each printer.
WITH ordered AS (
  SELECT
    "spoolHolderId",
    ROW_NUMBER() OVER (
      PARTITION BY "attachedPrinterId"
      ORDER BY
        CASE WHEN "name" ~ '^Slot [0-9]+$'
          THEN SUBSTRING("name" FROM '[0-9]+$')::INTEGER
          ELSE 999999
        END,
        "createdAt"
    ) - 1 AS new_slot_index
  FROM "spool_holders"
  WHERE "assignmentType" = 'PRINTER'
)
UPDATE "spool_holders" sh
SET "slotIndex" = o.new_slot_index
FROM ordered o
WHERE sh."spoolHolderId" = o."spoolHolderId";
