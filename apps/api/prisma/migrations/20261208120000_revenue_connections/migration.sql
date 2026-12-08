-- A site's connection to a payment provider (Stripe, Paddle) for revenue.
CREATE TABLE "revenue_connections" (
    "id" TEXT NOT NULL,
    "website_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "key_hint" TEXT NOT NULL,
    "account_label" TEXT NOT NULL DEFAULT '',
    "synced_through" TIMESTAMPTZ(6),
    "last_sync_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "revenue_connections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "revenue_connections_website_id_provider_key" ON "revenue_connections"("website_id", "provider");

ALTER TABLE "revenue_connections" ADD CONSTRAINT "revenue_connections_website_id_fkey" FOREIGN KEY ("website_id") REFERENCES "websites"("id") ON DELETE CASCADE ON UPDATE CASCADE;
