-- Schema changes that reached schema.prisma (and production, through the old
-- CI `prisma db push`) without a migration. Generated with
-- `prisma migrate diff --from-migrations --to-schema-datamodel`, then made
-- idempotent: databases that were db-pushed already have all of this, fresh
-- databases get it here. From now on schema changes go through migrations only.

-- AlterTable
ALTER TABLE "api_tokens" ALTER COLUMN "permissions" DROP DEFAULT;

-- AlterTable
ALTER TABLE "custom_roles" ALTER COLUMN "permissions" DROP DEFAULT;

-- AlterTable
ALTER TABLE "print_jobs" ADD COLUMN IF NOT EXISTS "endedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "printers" ADD COLUMN IF NOT EXISTS "activeTool" INTEGER,
ADD COLUMN IF NOT EXISTS "connectFingerprint" TEXT,
ADD COLUMN IF NOT EXISTS "connectMode" TEXT DEFAULT 'local',
ADD COLUMN IF NOT EXISTS "pendingCommand" JSONB,
ADD COLUMN IF NOT EXISTS "prusaConnectToken" TEXT,
ADD COLUMN IF NOT EXISTS "reloadJobState" JSONB,
ADD COLUMN IF NOT EXISTS "timelapseConfig" JSONB;

-- AlterTable
ALTER TABLE "spool_holders" ADD COLUMN IF NOT EXISTS "stagedEmpty" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "stagedSpoolId" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "webauthn_credentials" (
    "credentialId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "credentialData" JSONB NOT NULL,
    "signCount" INTEGER NOT NULL DEFAULT 0,
    "nickname" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "webauthn_credentials_pkey" PRIMARY KEY ("credentialId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "print_files" (
    "fileId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "storedName" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "contentType" TEXT NOT NULL,
    "printerModel" TEXT,
    "tools" JSONB,
    "estimatedTime" INTEGER,
    "filamentUsed" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "print_files_pkey" PRIMARY KEY ("fileId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "app_logs" (
    "logId" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "platform" TEXT,
    "meta" JSONB,
    "socketId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_logs_pkey" PRIMARY KEY ("logId")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "webauthn_credentials_userId_idx" ON "webauthn_credentials"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "print_files_storedName_key" ON "print_files"("storedName");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "app_logs_createdAt_idx" ON "app_logs"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "app_logs_level_idx" ON "app_logs"("level");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "printers_connectFingerprint_key" ON "printers"("connectFingerprint");

-- AddForeignKey (Postgres has no ADD CONSTRAINT IF NOT EXISTS)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'webauthn_credentials_userId_fkey') THEN
    ALTER TABLE "webauthn_credentials" ADD CONSTRAINT "webauthn_credentials_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("userId") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'spool_holders_stagedSpoolId_fkey') THEN
    ALTER TABLE "spool_holders" ADD CONSTRAINT "spool_holders_stagedSpoolId_fkey" FOREIGN KEY ("stagedSpoolId") REFERENCES "spools"("spoolId") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
