-- What the spool's NFC tag carries: OPENPRINTTAG (an OpenPrintTag NDEF record)
-- or NFC (a plain tag, identified by its chip UID only). NULL when no tag is
-- linked or the format was never recorded; startup backfills the tags whose
-- own instance_uuid proves they are OpenPrintTag.
ALTER TABLE "spools" ADD COLUMN IF NOT EXISTS "nfcTagFormat" TEXT;
