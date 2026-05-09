ALTER TABLE "user_preferences"
  ADD COLUMN "spoolSortBy"    TEXT NOT NULL DEFAULT 'createdAt',
  ADD COLUMN "spoolSortOrder" TEXT NOT NULL DEFAULT 'desc',
  ADD COLUMN "spoolGroupBy"   TEXT NOT NULL DEFAULT 'material';
