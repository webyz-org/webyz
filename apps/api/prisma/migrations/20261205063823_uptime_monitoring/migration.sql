-- CreateEnum
CREATE TYPE "UptimeStatus" AS ENUM ('PENDING', 'UP', 'DOWN');

-- CreateTable
CREATE TABLE "uptime_monitors" (
    "id" TEXT NOT NULL,
    "website_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'GET',
    "interval_seconds" INTEGER NOT NULL,
    "timeout_ms" INTEGER NOT NULL DEFAULT 10000,
    "degraded_ms" INTEGER,
    "failure_threshold" INTEGER NOT NULL DEFAULT 2,
    "recipients" TEXT[],
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "status" "UptimeStatus" NOT NULL DEFAULT 'PENDING',
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "failing_since" TIMESTAMPTZ(6),
    "last_checked_at" TIMESTAMPTZ(6),
    "last_result" TEXT,
    "last_status_code" INTEGER,
    "last_response_ms" INTEGER,
    "last_error" TEXT,
    "next_check_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "uptime_monitors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "uptime_incidents" (
    "id" TEXT NOT NULL,
    "monitor_id" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "resolved_at" TIMESTAMPTZ(6),
    "cause" TEXT NOT NULL,
    "status_code" INTEGER,

    CONSTRAINT "uptime_incidents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "uptime_monitors_website_id_idx" ON "uptime_monitors"("website_id");

-- CreateIndex
CREATE INDEX "uptime_monitors_paused_next_check_at_idx" ON "uptime_monitors"("paused", "next_check_at");

-- CreateIndex
CREATE INDEX "uptime_incidents_monitor_id_started_at_idx" ON "uptime_incidents"("monitor_id", "started_at");

-- AddForeignKey
ALTER TABLE "uptime_monitors" ADD CONSTRAINT "uptime_monitors_website_id_fkey" FOREIGN KEY ("website_id") REFERENCES "websites"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "uptime_incidents" ADD CONSTRAINT "uptime_incidents_monitor_id_fkey" FOREIGN KEY ("monitor_id") REFERENCES "uptime_monitors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
