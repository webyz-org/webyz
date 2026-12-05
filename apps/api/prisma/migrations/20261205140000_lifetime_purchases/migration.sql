-- The lifetime (Founder) offer: price tiers and purchases.
CREATE TYPE "LifetimePurchaseStatus" AS ENUM ('PENDING', 'PAID', 'REFUNDED');

CREATE TABLE "lifetime_tiers" (
    "tier" INTEGER NOT NULL,
    "price_cents" INTEGER NOT NULL,
    "seats" INTEGER NOT NULL,
    "provider_price_id" TEXT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "lifetime_tiers_pkey" PRIMARY KEY ("tier")
);

CREATE UNIQUE INDEX "lifetime_tiers_provider_price_id_key" ON "lifetime_tiers"("provider_price_id");

CREATE TABLE "lifetime_purchases" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "tier" INTEGER NOT NULL,
    "price_cents" INTEGER NOT NULL,
    "status" "LifetimePurchaseStatus" NOT NULL DEFAULT 'PENDING',
    "provider_transaction_id" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "paid_at" TIMESTAMPTZ(6),
    "refunded_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lifetime_purchases_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "lifetime_purchases_provider_transaction_id_key" ON "lifetime_purchases"("provider_transaction_id");
CREATE INDEX "lifetime_purchases_user_id_status_idx" ON "lifetime_purchases"("user_id", "status");
CREATE INDEX "lifetime_purchases_status_expires_at_idx" ON "lifetime_purchases"("status", "expires_at");

ALTER TABLE "lifetime_purchases" ADD CONSTRAINT "lifetime_purchases_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
