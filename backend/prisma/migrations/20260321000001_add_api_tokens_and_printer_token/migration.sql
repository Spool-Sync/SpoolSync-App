-- Add API tokens table for long-lived external integration tokens
CREATE TABLE "api_tokens" (
    "tokenId"     TEXT NOT NULL,
    "name"        TEXT NOT NULL,
    "tokenHash"   TEXT NOT NULL,
    "prefix"      TEXT NOT NULL,
    "permissions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "userId"      TEXT,
    "lastUsedAt"  TIMESTAMP(3),
    "expiresAt"   TIMESTAMP(3),
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_tokens_pkey" PRIMARY KEY ("tokenId")
);

-- Unique index on hash (used for lookup on every authenticated request)
CREATE UNIQUE INDEX "api_tokens_tokenHash_key" ON "api_tokens"("tokenHash");

-- FK to users (nullable — system tokens have no owner)
ALTER TABLE "api_tokens"
    ADD CONSTRAINT "api_tokens_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Add per-printer callback token hash to the printers table
ALTER TABLE "printers" ADD COLUMN "printerTokenHash" TEXT;
CREATE UNIQUE INDEX "printers_printerTokenHash_key" ON "printers"("printerTokenHash");
