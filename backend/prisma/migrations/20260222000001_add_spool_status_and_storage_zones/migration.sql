-- CreateEnum
CREATE TYPE "SpoolStatus" AS ENUM ('ACTIVE', 'SPENT');

-- AlterTable: add status column to spools (default ACTIVE for all existing rows)
ALTER TABLE "spools" ADD COLUMN "status" "SpoolStatus" NOT NULL DEFAULT 'ACTIVE';

-- CreateTable: storage zones
CREATE TABLE "storage_zones" (
    "zoneId" TEXT NOT NULL,
    "storageLocationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "storage_zones_pkey" PRIMARY KEY ("zoneId")
);

-- AlterTable: add optional zoneId to storage_location_spools
ALTER TABLE "storage_location_spools" ADD COLUMN "zoneId" TEXT;

-- AddForeignKey: storage_zones → storage_locations (CASCADE on parent delete)
ALTER TABLE "storage_zones" ADD CONSTRAINT "storage_zones_storageLocationId_fkey"
    FOREIGN KEY ("storageLocationId")
    REFERENCES "storage_locations"("storageLocationId")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: storage_location_spools → storage_zones (SET NULL when zone deleted)
ALTER TABLE "storage_location_spools" ADD CONSTRAINT "storage_location_spools_zoneId_fkey"
    FOREIGN KEY ("zoneId")
    REFERENCES "storage_zones"("zoneId")
    ON DELETE SET NULL ON UPDATE CASCADE;
