import { useState } from "react";

import { Button } from "../../../shared/components/ui/button";
import { Card, CardContent } from "../../../shared/components/ui/card";
import { SelectField } from "../../../shared/components/Field";
import { useUpdateWebsite } from "../../websites/hooks/useWebsite";
import type { Website } from "../../websites/types";

/** Every ISO 4217 code the browser knows, with its English name. */
const currencyOptions = (current: string): { code: string; label: string }[] => {
  let codes: string[] = [];
  try {
    codes = Intl.supportedValuesOf("currency");
  } catch {
    codes = ["USD", "EUR", "GBP", "INR", "AUD", "CAD", "JPY"];
  }
  if (!codes.includes(current)) codes = [current, ...codes];
  const names = (() => {
    try {
      return new Intl.DisplayNames(["en"], { type: "currency" });
    } catch {
      return undefined;
    }
  })();
  return codes.map((code) => ({ code, label: `${code} - ${names?.of(code) ?? code}` }));
};

const EXAMPLE = `webyz.event("Purchase", {
  revenue: 49.99,
  currency: "USD",
  order_id: "A-1001"
})`;

/**
 * Revenue: how to send it, the currency it is reported in, and whether the
 * shared dashboard shows it.
 */
export default function RevenueSettings({ site }: { site: Website }) {
  const update = useUpdateWebsite(site.id);
  const [currency, setCurrency] = useState(site.currency);
  const [revenuePublic, setRevenuePublic] = useState(site.revenuePublic);
  const dirty = currency !== site.currency || revenuePublic !== site.revenuePublic;

  return (
    <Card>
      <CardContent className="space-y-4">
        <div>
          <h2 className="font-medium">Revenue</h2>
          <p className="text-sm text-text-muted">
            Add an amount to any custom event and it is counted as revenue: on the overview, per goal, and
            per source, country and device.
          </p>
        </div>

        <pre className="overflow-x-auto rounded-lg border border-border bg-bg px-3 py-2.5 text-[12.5px] leading-relaxed">
          <code>{EXAMPLE}</code>
        </pre>
        <ul className="list-disc space-y-1 pl-5 text-sm text-text-muted">
          <li>
            <code>revenue</code> is in the currency's main unit (49.99, not 4999). A negative amount is a refund.
          </li>
          <li>
            <code>currency</code> is optional and defaults to the reporting currency below. Other currencies are
            converted at the day's rate.
          </li>
          <li>
            <code>order_id</code> is optional and recommended: the same order is counted once, however often the
            confirmation page is reloaded.
          </li>
        </ul>

        <SelectField
          label="Reporting currency"
          value={currency}
          onChange={(e) => setCurrency(e.target.value)}
          helperText="Every amount is shown in this currency. Changing it converts what is already recorded at today's rate."
        >
          {currencyOptions(site.currency).map((option) => (
            <option key={option.code} value={option.code}>
              {option.label}
            </option>
          ))}
        </SelectField>

        <label className="flex items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={revenuePublic}
            onChange={(e) => setRevenuePublic(e.target.checked)}
          />
          <span>
            Show revenue on the shared dashboard
            <span className="block text-text-muted">
              Off by default: a public link shows traffic, not takings.
            </span>
          </span>
        </label>

        <div className="flex items-center gap-3">
          <Button
            onClick={() =>
              update.mutate({
                ...(currency !== site.currency ? { currency } : {}),
                ...(revenuePublic !== site.revenuePublic ? { revenuePublic } : {}),
              })
            }
            disabled={update.isPending || !dirty}
          >
            {update.isPending ? "Saving..." : "Save changes"}
          </Button>
          {update.isSuccess && !dirty && <span className="text-sm text-success">Saved</span>}
          {update.error && (
            <span className="text-sm text-danger">{(update.error as { message?: string }).message}</span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
