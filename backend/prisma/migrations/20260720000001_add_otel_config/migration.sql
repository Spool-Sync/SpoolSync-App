-- Fleet-wide OpenTelemetry relay config (single row). Printers emit OTLP over
-- their SpoolSync link; the backend forwards to `endpoint`. Off by default.
CREATE TABLE "otel_configs" (
    "id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "endpoint" TEXT NOT NULL DEFAULT '',
    "headers" JSONB,
    "logsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "metricsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "serviceName" TEXT NOT NULL DEFAULT 'spoolsync-printer',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "otel_configs_pkey" PRIMARY KEY ("id")
);
