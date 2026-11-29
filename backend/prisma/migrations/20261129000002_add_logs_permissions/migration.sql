-- Reading and clearing logs now need logs:view and logs:delete (before, any
-- signed-in user could). Roles that could already manage settings get both, so
-- the system Administrator role and admin-like custom roles keep access.
UPDATE "custom_roles"
SET "permissions" = array_cat(
      "permissions",
      ARRAY(SELECT p FROM unnest(ARRAY['logs:view', 'logs:delete']::TEXT[]) AS p
            WHERE NOT (p = ANY("permissions")))
    ),
    "updatedAt" = CURRENT_TIMESTAMP
WHERE ("isSystem" = true OR 'settings:edit' = ANY("permissions"))
  AND NOT ("permissions" @> ARRAY['logs:view', 'logs:delete']::TEXT[]);
