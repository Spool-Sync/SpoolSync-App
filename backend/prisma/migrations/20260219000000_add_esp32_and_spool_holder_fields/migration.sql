-- CreateEnum
CREATE TYPE "SpoolHolderAssignment" AS ENUM ('PRINTER', 'STORAGE', 'INGEST_POINT');

-- CreateTable
CREATE TABLE "esp32_devices" (
    "deviceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "uniqueDeviceId" TEXT NOT NULL,
    "ipAddress" TEXT,
    "lastSeen" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "esp32_devices_pkey" PRIMARY KEY ("deviceId")
);

-- CreateIndex
CREATE UNIQUE INDEX "esp32_devices_uniqueDeviceId_key" ON "esp32_devices"("uniqueDeviceId");

-- AlterTable
ALTER TABLE "spool_holders"
    ADD COLUMN "assignmentType" "SpoolHolderAssignment" NOT NULL DEFAULT 'INGEST_POINT',
    ADD COLUMN "storageLocationId" TEXT,
    ADD COLUMN "esp32DeviceId" TEXT,
    ADD COLUMN "channel" INTEGER,
    ADD COLUMN "hasLoadCell" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "loadCellOffset" DOUBLE PRECISION,
    ADD COLUMN "loadCellScale" DOUBLE PRECISION,
    ADD COLUMN "hasNfc" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "nfcReaderChannel" INTEGER;

-- AddForeignKey
ALTER TABLE "spool_holders" ADD CONSTRAINT "spool_holders_storageLocationId_fkey"
    FOREIGN KEY ("storageLocationId") REFERENCES "storage_locations"("storageLocationId")
    ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spool_holders" ADD CONSTRAINT "spool_holders_esp32DeviceId_fkey"
    FOREIGN KEY ("esp32DeviceId") REFERENCES "esp32_devices"("deviceId")
    ON DELETE SET NULL ON UPDATE CASCADE;
