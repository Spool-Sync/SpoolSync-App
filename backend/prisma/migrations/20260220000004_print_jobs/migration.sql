-- Add printingStartedAt to printers
ALTER TABLE "printers" ADD COLUMN "printingStartedAt" TIMESTAMP(3);

-- Add printStartWeight_g to spools
ALTER TABLE "spools" ADD COLUMN "printStartWeight_g" DOUBLE PRECISION;

-- Create print_jobs table
CREATE TABLE "print_jobs" (
  "printJobId" TEXT NOT NULL,
  "printerId" TEXT NOT NULL,
  "spoolId" TEXT,
  "filamentUsed_g" DOUBLE PRECISION,
  "fileName" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL,
  "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "print_jobs_pkey" PRIMARY KEY ("printJobId"),
  CONSTRAINT "print_jobs_printerId_fkey" FOREIGN KEY ("printerId") REFERENCES "printers"("printerId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "print_jobs_spoolId_fkey" FOREIGN KEY ("spoolId") REFERENCES "spools"("spoolId") ON DELETE SET NULL ON UPDATE CASCADE
);
