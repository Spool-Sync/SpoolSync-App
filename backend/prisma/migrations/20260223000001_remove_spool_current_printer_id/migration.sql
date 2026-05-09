-- Drop the foreign key constraint first, then the column.
-- This eliminates the only source of printer/spool desync:
-- previously Spool.currentPrinterId could disagree with
-- SpoolHolder.attachedPrinterId + associatedSpoolId.
-- Printer association is now derived exclusively from the SpoolHolder relation.

ALTER TABLE "spools" DROP COLUMN IF EXISTS "currentPrinterId";
