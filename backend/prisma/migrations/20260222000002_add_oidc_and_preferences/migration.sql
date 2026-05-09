-- CreateTable: oidc_configs
CREATE TABLE "oidc_configs" (
    "id"           TEXT NOT NULL,
    "issuer"       TEXT NOT NULL,
    "clientId"     TEXT NOT NULL,
    "clientSecret" TEXT NOT NULL,
    "callbackUrl"  TEXT NOT NULL,
    "enabled"      BOOLEAN NOT NULL DEFAULT false,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMP(3) NOT NULL,

    CONSTRAINT "oidc_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable: user_preferences
CREATE TABLE "user_preferences" (
    "userId"          TEXT NOT NULL,
    "favoriteBrands"  TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ingestStationId" TEXT,
    "useIngestMode"   BOOLEAN NOT NULL DEFAULT false,
    "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"       TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_preferences_pkey" PRIMARY KEY ("userId")
);

-- AddForeignKey: user_preferences.userId → users.userId (cascade delete)
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("userId") ON DELETE CASCADE ON UPDATE CASCADE;
