-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'USER');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('IN_STOCK', 'REORDER_NEEDED', 'ORDERED', 'DELIVERED');

-- CreateEnum
CREATE TYPE "PrinterStatus" AS ENUM ('OPERATIONAL', 'PRINTING', 'PAUSED', 'ERROR', 'OFFLINE', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "StorageLocationType" AS ENUM ('DRYER', 'LONG_TERM_STORAGE', 'OPEN_SHELF', 'OTHER');

-- CreateEnum
CREATE TYPE "SpoolHolderType" AS ENUM ('ACTIVE', 'PASSIVE');

-- CreateTable
CREATE TABLE "users" (
    "userId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT,
    "roles" "Role"[] DEFAULT ARRAY['USER']::"Role"[],
    "provider" TEXT,
    "providerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "filament_types" (
    "filamentTypeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "color" TEXT,
    "colorHex" TEXT,
    "material" TEXT NOT NULL,
    "diameter_mm" DOUBLE PRECISION NOT NULL DEFAULT 1.75,
    "density_g_cm3" DOUBLE PRECISION,
    "sourceApiId" TEXT,
    "custom" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "filament_types_pkey" PRIMARY KEY ("filamentTypeId")
);

-- CreateTable
CREATE TABLE "spools" (
    "spoolId" TEXT NOT NULL,
    "filamentTypeId" TEXT NOT NULL,
    "initialWeight_g" DOUBLE PRECISION NOT NULL,
    "currentWeight_g" DOUBLE PRECISION NOT NULL,
    "dateAdded" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "currentLocationId" TEXT,
    "currentPrinterId" TEXT,
    "nfcTagId" TEXT,
    "reorderThreshold_g" DOUBLE PRECISION,
    "orderStatus" "OrderStatus" NOT NULL DEFAULT 'IN_STOCK',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "spools_pkey" PRIMARY KEY ("spoolId")
);

-- CreateTable
CREATE TABLE "printers" (
    "printerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "connectionDetails" JSONB NOT NULL,
    "status" "PrinterStatus" NOT NULL DEFAULT 'UNKNOWN',
    "currentJobDetails" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "printers_pkey" PRIMARY KEY ("printerId")
);

-- CreateTable
CREATE TABLE "spool_holders" (
    "spoolHolderId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "SpoolHolderType" NOT NULL DEFAULT 'PASSIVE',
    "locationDescription" TEXT,
    "attachedPrinterId" TEXT,
    "nfcTagId" TEXT,
    "currentWeight_g" DOUBLE PRECISION,
    "associatedSpoolId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "spool_holders_pkey" PRIMARY KEY ("spoolHolderId")
);

-- CreateTable
CREATE TABLE "storage_locations" (
    "storageLocationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "StorageLocationType" NOT NULL DEFAULT 'OTHER',
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "storage_locations_pkey" PRIMARY KEY ("storageLocationId")
);

-- CreateTable
CREATE TABLE "storage_location_spools" (
    "storageLocationId" TEXT NOT NULL,
    "spoolId" TEXT NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "storage_location_spools_pkey" PRIMARY KEY ("storageLocationId","spoolId")
);

-- CreateTable
CREATE TABLE "orders" (
    "orderId" TEXT NOT NULL,
    "filamentTypeId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'spools',
    "status" "OrderStatus" NOT NULL DEFAULT 'ORDERED',
    "orderDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "estimatedDeliveryDate" TIMESTAMP(3),
    "retailer" TEXT,
    "orderUrl" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("orderId")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "spools_nfcTagId_key" ON "spools"("nfcTagId");

-- CreateIndex
CREATE UNIQUE INDEX "spool_holders_nfcTagId_key" ON "spool_holders"("nfcTagId");

-- CreateIndex
CREATE UNIQUE INDEX "spool_holders_associatedSpoolId_key" ON "spool_holders"("associatedSpoolId");

-- AddForeignKey
ALTER TABLE "spools" ADD CONSTRAINT "spools_filamentTypeId_fkey" FOREIGN KEY ("filamentTypeId") REFERENCES "filament_types"("filamentTypeId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spools" ADD CONSTRAINT "spools_currentPrinterId_fkey" FOREIGN KEY ("currentPrinterId") REFERENCES "printers"("printerId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spool_holders" ADD CONSTRAINT "spool_holders_attachedPrinterId_fkey" FOREIGN KEY ("attachedPrinterId") REFERENCES "printers"("printerId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spool_holders" ADD CONSTRAINT "spool_holders_associatedSpoolId_fkey" FOREIGN KEY ("associatedSpoolId") REFERENCES "spools"("spoolId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "storage_location_spools" ADD CONSTRAINT "storage_location_spools_storageLocationId_fkey" FOREIGN KEY ("storageLocationId") REFERENCES "storage_locations"("storageLocationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "storage_location_spools" ADD CONSTRAINT "storage_location_spools_spoolId_fkey" FOREIGN KEY ("spoolId") REFERENCES "spools"("spoolId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_filamentTypeId_fkey" FOREIGN KEY ("filamentTypeId") REFERENCES "filament_types"("filamentTypeId") ON DELETE RESTRICT ON UPDATE CASCADE;

