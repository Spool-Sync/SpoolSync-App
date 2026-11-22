-- The filament a new spool of a type holds: the OpenPrintTag package's
-- nominal_netto_full_weight. IF NOT EXISTS because CI's db push can add the
-- column before this migration runs.
ALTER TABLE "filament_types" ADD COLUMN IF NOT EXISTS "netWeight_g" DOUBLE PRECISION;
