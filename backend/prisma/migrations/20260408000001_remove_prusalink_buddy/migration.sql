-- Migrate existing prusalink_buddy printers to prusalink (standard) and mark them
-- offline so users are prompted to re-register with the new connect_server firmware.
UPDATE "printers"
SET
  "type"              = 'prusalink',
  "status"            = 'OFFLINE',
  "connectionDetails" = '{}',
  "printerTokenHash"  = NULL
WHERE "type" = 'prusalink_buddy';
