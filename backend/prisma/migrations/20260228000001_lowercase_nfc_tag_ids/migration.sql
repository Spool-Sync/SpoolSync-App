-- Nullify any spool where lowercasing would collide with an existing row
UPDATE spools
SET "nfcTagId" = NULL
WHERE "nfcTagId" IS NOT NULL
  AND "nfcTagId" <> LOWER("nfcTagId")
  AND EXISTS (
    SELECT 1 FROM spools s2
    WHERE s2."nfcTagId" = LOWER(spools."nfcTagId")
      AND s2."spoolId" <> spools."spoolId"
  );

-- Lowercase the remaining mixed-case NFC tag IDs
UPDATE spools
SET "nfcTagId" = LOWER("nfcTagId")
WHERE "nfcTagId" IS NOT NULL AND "nfcTagId" <> LOWER("nfcTagId");

-- Same for spool_holders
UPDATE spool_holders
SET "nfcTagId" = NULL
WHERE "nfcTagId" IS NOT NULL
  AND "nfcTagId" <> LOWER("nfcTagId")
  AND EXISTS (
    SELECT 1 FROM spool_holders h2
    WHERE h2."nfcTagId" = LOWER(spool_holders."nfcTagId")
      AND h2."spoolHolderId" <> spool_holders."spoolHolderId"
  );

UPDATE spool_holders
SET "nfcTagId" = LOWER("nfcTagId")
WHERE "nfcTagId" IS NOT NULL AND "nfcTagId" <> LOWER("nfcTagId");
