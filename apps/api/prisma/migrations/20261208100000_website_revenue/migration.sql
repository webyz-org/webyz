-- Revenue reporting: the currency a site's amounts are shown in, and whether
-- a shared dashboard may show them.
ALTER TABLE "websites" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE "websites" ADD COLUMN "revenue_public" BOOLEAN NOT NULL DEFAULT false;
