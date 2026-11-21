-- OpenPrintTag material uuid on filament types, for the OpenPrintTag catalogue
-- import and for Prusa Connect.
ALTER TABLE "filament_types" ADD COLUMN "optMaterialUuid" TEXT;
CREATE UNIQUE INDEX "filament_types_optMaterialUuid_key" ON "filament_types"("optMaterialUuid");

-- Archiving a spool: when, why, and a note.
ALTER TABLE "spools" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "spools" ADD COLUMN "archiveReason" TEXT;
ALTER TABLE "spools" ADD COLUMN "archiveNote" TEXT;
