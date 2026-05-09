-- Fix: drop and re-add the FK with ON DELETE SET NULL so that deleting a
-- printer automatically nulls out spool.currentPrinterId instead of failing
-- or leaving a dangling reference.

ALTER TABLE "spools" DROP CONSTRAINT IF EXISTS "spools_currentPrinterId_fkey";

ALTER TABLE "spools"
  ADD CONSTRAINT "spools_currentPrinterId_fkey"
  FOREIGN KEY ("currentPrinterId")
  REFERENCES "printers"("printerId")
  ON DELETE SET NULL
  ON UPDATE CASCADE;
