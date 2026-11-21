-- OpenPrintTag instance_uuid of a tagged spool, the id Prusa printers and
-- Prusa Connect report. Existing rows are backfilled from nfcTagId at startup
-- (backfillOptInstanceUuids), since UUIDv5 over raw UID bytes is not done here.
ALTER TABLE "spools" ADD COLUMN "optInstanceUuid" TEXT;

CREATE UNIQUE INDEX "spools_optInstanceUuid_key" ON "spools"("optInstanceUuid");
