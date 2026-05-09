-- Migration: add_rbac
-- Replaces flat Role enum with CustomRole model and isSuperAdmin flag.

-- Step 1: Add isSuperAdmin column (default false)
ALTER TABLE "users" ADD COLUMN "isSuperAdmin" BOOLEAN NOT NULL DEFAULT false;

-- Step 2: Promote existing ADMIN users to isSuperAdmin
UPDATE "users" SET "isSuperAdmin" = true WHERE 'ADMIN' = ANY("roles");

-- Step 3: Create custom_roles table
CREATE TABLE "custom_roles" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "permissions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "custom_roles_pkey" PRIMARY KEY ("id")
);

-- Step 4: Unique index on role name
CREATE UNIQUE INDEX "custom_roles_name_key" ON "custom_roles"("name");

-- Step 5: Create join table for User <-> CustomRole many-to-many
CREATE TABLE "_CustomRoleToUser" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL
);

CREATE UNIQUE INDEX "_CustomRoleToUser_AB_unique" ON "_CustomRoleToUser"("A", "B");
CREATE INDEX "_CustomRoleToUser_B_index" ON "_CustomRoleToUser"("B");

ALTER TABLE "_CustomRoleToUser" ADD CONSTRAINT "_CustomRoleToUser_A_fkey" FOREIGN KEY ("A") REFERENCES "custom_roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "_CustomRoleToUser" ADD CONSTRAINT "_CustomRoleToUser_B_fkey" FOREIGN KEY ("B") REFERENCES "users"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Step 6: Drop old roles column and Role enum
ALTER TABLE "users" DROP COLUMN "roles";
DROP TYPE "Role";
