"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Banknote, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TouchNumpad } from "@/components/pos/touch-numpad";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/api/client";
import { ApiError, errorMessage, stockShortages } from "@/lib/api/errors";
import { formatKhr, formatUsd } from "@/lib/format";
import { fromCents, previewTotals, toCents } from "@/lib/money";
import { DEFAULT_PUBLIC_SETTINGS, publicSettingsQueryOptions } from "@/lib/query/settings";
import { cashTenderedSchema } from "@/schemas/checkout";
import { selectCheckoutItems, useCartStore } from "@/stores/cart-store";
import type { CashCheckoutResult, Order, Quote, StockShortage } from "@/types/order";

type Currency = "usd" | "khr";

const USD_BILL_STEPS = [5, 10, 20, 50, 100] as const;
const KHR_BILLS = [10000, 20000, 50000, 100000, 200000] as const;
const MAX_QUICK_BUTTONS = 6;

/** Smart higher USD amounts strictly above the total. */
function usdQuickAmounts(totalUsd: number): number[] {
  const totalCents = toCents(totalUsd);
  const amounts = new Set<number>();

  for (const step of USD_BILL_STEPS) {
    const next = (Math.floor(totalCents / (step * 100)) + 1) * step * 100;
    if (next > totalCents) amounts.add(next);
  }

  return [...amounts]
    .sort((a, b) => a - b)
    .slice(0, MAX_QUICK_BUTTONS - 1)
    .map(fromCents);
}

/** Smart higher KHR bill amounts strictly above the total. */
function khrQuickAmounts(totalKhr: number): number[] {
  const amounts = new Set<number>();
  const next10k = (Math.floor(totalKhr / 10000) + 1) * 10000;

  amounts.add(next10k);
  amounts.add(next10k + 10000);

  for (const bill of KHR_BILLS) {
    if (bill > totalKhr) amounts.add(bill);
  }

  return [...amounts].sort((a, b) => a - b).slice(0, MAX_QUICK_BUTTONS - 1);
}

function sanitizeAmount(raw: string, allowDecimal: boolean): string {
  let cleaned = raw.replace(/[^\d.]/g, "");

  if (!allowDecimal) return cleaned.replace(/\./g, "");

  const firstDot = cleaned.indexOf(".");

  if (firstDot !== -1) {
    const whole = cleaned.slice(0, firstDot);
    const decimals = cleaned.slice(firstDot + 1).replace(/\./g, "").slice(0, 2);

    cleaned = `${whole}.${decimals}`;
  }

  return cleaned;
}

interface CashCheckoutModalProps {
  onClose: () => void;
  onPaid: (order: Order) => void;
}

export function CashCheckoutModal({ onClose, onPaid }: CashCheckoutModalProps) {
  const lines = useCartStore((state) => state.lines);
  const applyShortages = useCartStore((state) => state.applyShortages);
  const clear = useCartStore((state) => state.clear);
  const syncFromQuote = useCartStore((state) => state.syncFromQuote);
  const queryClient = useQueryClient();

  // Snapshot of the cart when the modal opened: what we quote is what we charge.
  const [items] = useState(() => selectCheckoutItems(lines));
  const [previewLines] = useState(() =>
    lines.map((line) => ({ price: line.price, quantity: line.quantity })),
  );
  const [currency, setCurrency] = useState<Currency>("usd");
  const [tendered, setTendered] = useState("");
  const [numpadOpen, setNumpadOpen] = useState(false);
  const [checkoutShortages, setCheckoutShortages] = useState<StockShortage[]>([]);
  const [fieldError, setFieldError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);

  const quote = useQuery({
    queryKey: ["quote", items],
    queryFn: ({ signal }) => api<Quote>("orders/quote", { method: "POST", body: { items }, signal }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const settings = useQuery(publicSettingsQueryOptions());
  const quoteShortages = stockShortages(quote.error);

  useEffect(() => {
    if (quoteShortages) {
      applyShortages(quoteShortages);
      // Show the new stock badges on the menu right away.
      void queryClient.invalidateQueries({ queryKey: ["products"] });
    }
  }, [quoteShortages, applyShortages, queryClient]);

  // The quote is the truth: bring the cart's prices and stock caps in line with it.
  const quoted = quote.data;

  useEffect(() => {
    if (quoted) syncFromQuote(quoted.items);
  }, [quoted, syncFromQuote]);

  // Build the estimate with the same tax rate the server uses, so a real price
  // change is the only reason the warning banner can show up.
  const previewTaxRate = Number(
    quote.data?.tax_rate ??
      settings.data?.tax_rate_percent ??
      DEFAULT_PUBLIC_SETTINGS.tax_rate_percent,
  );
  const previewTotal = useMemo(
    () => previewTotals(previewLines, previewTaxRate).total,
    [previewLines, previewTaxRate],
  );
  const priceChanged = quoted !== undefined && toCents(quoted.total_price) !== toCents(previewTotal);

  const total = quote.data?.total_price ?? 0;
  const totalKhr = quote.data?.total_khr ?? 0;
  const exchangeRate = quote.data?.exchange_rate ?? 0;

  const isUsd = currency === "usd";
  const amount = Number.parseFloat(tendered);
  const hasAmount = Number.isFinite(amount) && tendered.trim() !== "";

  const tenderedUsd = hasAmount ? (isUsd ? amount : amount / exchangeRate) : 0;
  const enough = hasAmount && exchangeRate > 0 && toCents(tenderedUsd) >= toCents(total);

  const changeUsd = enough
    ? isUsd
      ? fromCents(toCents(amount) - toCents(total))
      : Math.max(0, amount - totalKhr) / exchangeRate
    : 0;
  const changeKhr = enough
    ? isUsd
      ? changeUsd * exchangeRate
      : Math.max(0, amount - totalKhr)
    : 0;

  const checkout = useMutation({
    mutationFn: (cashTenderedUsd: number) =>
      api<CashCheckoutResult>("orders/checkout/cash", {
        method: "POST",
        body: { items, cash_tendered: cashTenderedUsd },
      }),
    onSuccess: ({ order }) => {
      clear();
      onPaid(order);
    },
    onError: (error) => {
      const found = stockShortages(error);

      if (found) {
        applyShortages(found);
        setCheckoutShortages(found);
        void queryClient.invalidateQueries({ queryKey: ["products"] });
        return;
      }

      if (error instanceof ApiError && error.fieldErrors?.cash_tendered?.[0]) {
        setFieldError(error.fieldErrors.cash_tendered[0]);
        return;
      }

      toast.error(errorMessage(error, "Checkout failed."));
    },
  });

  const quickButtons = useMemo(() => {
    if (isUsd) {
      return [
        { key: "exact", label: "Exact", sublabel: formatUsd(total), amount: total },
        ...usdQuickAmounts(total).map((value) => ({
          key: `usd-${value}`,
          label: formatUsd(value),
          sublabel: null as string | null,
          amount: value,
        })),
      ];
    }

    const exactKhr = Math.ceil(totalKhr / 100) * 100;

    return [
      { key: "exact", label: "Exact", sublabel: formatKhr(exactKhr), amount: exactKhr },
      ...khrQuickAmounts(totalKhr).map((value) => ({
        key: `khr-${value}`,
        label: formatKhr(value),
        sublabel: null as string | null,
        amount: value,
      })),
    ];
  }, [isUsd, total, totalKhr]);

  const closeNumpad = useCallback(() => setNumpadOpen(false), []);

  function changeCurrency(next: Currency) {
    if (next === currency) return;

    // Clear the amount so a KHR number is never submitted as USD.
    setCurrency(next);
    setTendered("");
    setFieldError(null);
    setNumpadOpen(false);
  }

  function pickQuickAmount(value: number) {
    setTendered(isUsd ? String(fromCents(toCents(value))) : String(Math.round(value)));
    setFieldError(null);
  }

  function updateTendered(raw: string) {
    setTendered(sanitizeAmount(raw, isUsd));
    setFieldError(null);
  }

  function submit() {
    setFieldError(null);

    if (!enough) {
      setFieldError("Cash is less than the total due");
      return;
    }

    const cashTenderedUsd = isUsd
      ? amount
      : Number((amount / exchangeRate).toFixed(2));

    const parsed = cashTenderedSchema(total).safeParse({
      cash_tendered: hasAmount ? cashTenderedUsd : undefined,
    });

    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? "Invalid amount");
      return;
    }

    checkout.mutate(parsed.data.cash_tendered);
  }

  const shortages = checkoutShortages.length > 0 ? checkoutShortages : (quoteShortages ?? []);
  const blocked = shortages.length > 0;

  const changeDisplay = isUsd
    ? {
        primary: enough ? formatUsd(changeUsd) : "$0.00",
        secondary: enough ? formatKhr(changeKhr) : formatKhr(0),
      }
    : {
        primary: enough ? formatKhr(changeKhr) : formatKhr(0),
        secondary: enough ? formatUsd(changeUsd) : "$0.00",
      };

  const showForm = !quote.isPending && !blocked && !quote.isError;
  const showNumpad = showForm && numpadOpen;
  const rateText = `rate ${(quote.data?.exchange_rate ?? 0).toLocaleString("en-US")}`;
  const totalPrimary = isUsd
    ? formatUsd(quote.data?.total_price ?? 0)
    : formatKhr(quote.data?.total_khr ?? 0);
  const totalSecondary = isUsd
    ? formatKhr(quote.data?.total_khr ?? 0)
    : formatUsd(quote.data?.total_price ?? 0);

  return (
    <Dialog open onOpenChange={(open) => !open && !checkout.isPending && onClose()}>
      <DialogContent className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-md flex-col gap-0 overflow-hidden p-0 sm:max-w-md sm:p-0">
        <DialogHeader className="shrink-0 border-b border-slate-200 px-5 py-3 pr-12">
          <DialogTitle className="flex items-center gap-2 text-lg sm:text-xl">
            <Banknote className="size-5 text-emerald-700" aria-hidden /> Cash payment
          </DialogTitle>
          <DialogDescription className="text-xs sm:text-sm">
            Enter the cash received from the customer.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-y-contain px-5 py-3">
        {quote.isPending ? (
          <div className="flex justify-center p-10">
            <Loader2 className="size-6 animate-spin text-[#0096c7]" aria-label="Loading total" />
          </div>
        ) : blocked ? (
          <div role="alert" className="space-y-3 rounded-xl border-2 border-amber-400 bg-amber-50 p-4 text-amber-950">
            <p className="flex items-center gap-2 font-semibold">
              <AlertCircle className="size-5" aria-hidden /> Not enough stock
            </p>
            <ul className="list-disc space-y-1 pl-6 text-sm">
              {shortages.map((shortage) => (
                <li key={shortage.product_id}>
                  <strong>{shortage.product_name}</strong>: requested {shortage.requested}, only{" "}
                  {shortage.available} available. The cart was adjusted.
                </li>
              ))}
            </ul>
            <Button onClick={onClose} className="h-12 w-full bg-slate-900 text-white hover:bg-slate-800">
              Review order
            </Button>
          </div>
        ) : quote.isError ? (
          <div role="alert" className="space-y-3 rounded-xl border-2 border-red-300 bg-red-50 p-4 text-red-950">
            <p className="font-semibold">Could not get the total</p>
            <p className="text-sm">{errorMessage(quote.error)}</p>
            <Button onClick={() => void quote.refetch()} className="h-12 bg-slate-900 text-white">
              Try again
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            {priceChanged ? (
              <div role="status" className="rounded-xl border-2 border-amber-500 bg-amber-50 p-2.5 text-xs font-medium leading-relaxed text-amber-950 sm:text-sm">
                Prices or stock changed since you built this order. The total below is the current one
                (was {formatUsd(previewTotal)}).
              </div>
            ) : null}

            <div className="rounded-xl bg-slate-900 p-3 text-white">
              <p className="text-sm text-slate-300">Total due</p>
              <p className="text-3xl font-extrabold tabular-nums">{totalPrimary}</p>
              <p className="mt-1 text-xs tabular-nums text-slate-300 sm:text-sm">
                {totalSecondary}
                {" \u00b7 "}
                {rateText}
              </p>
              <dl className="mt-2 flex gap-6 border-t border-slate-700 pt-2 text-xs tabular-nums text-slate-300">
                <div>
                  <dt>Subtotal</dt>
                  <dd className="text-sm text-white">{formatUsd(quote.data.sub_total_price)}</dd>
                </div>
                <div>
                  <dt>Tax ({quote.data.tax_rate}%)</dt>
                  <dd className="text-sm text-white">{formatUsd(quote.data.tax_amount)}</dd>
                </div>
              </dl>
            </div>

            <div
              role="tablist"
              aria-label="Cash currency"
              className="grid grid-cols-2 gap-1 rounded-xl border-2 border-slate-200 bg-slate-100 p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={isUsd}
                onClick={() => changeCurrency("usd")}
                className={
                  isUsd
                    ? "h-10 rounded-lg bg-[#0d253f] text-sm font-bold text-[#f8f9fa] sm:text-base"
                    : "h-10 rounded-lg text-sm font-bold text-slate-600 hover:bg-white sm:text-base"
                }
              >
                USD ($)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={!isUsd}
                onClick={() => changeCurrency("khr")}
                className={
                  !isUsd
                    ? "h-10 rounded-lg bg-[#0d253f] text-sm font-bold text-[#f8f9fa] sm:text-base"
                    : "h-10 rounded-lg text-sm font-bold text-slate-600 hover:bg-white sm:text-base"
                }
              >
                {"KHR (\u17db)"}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {quickButtons.map((button) => (
                <Button
                  key={button.key}
                  type="button"
                  variant="outline"
                  onClick={() => pickQuickAmount(button.amount)}
                  className="h-12 flex-col gap-0 border-2 border-slate-300 px-2 text-sm font-bold leading-tight sm:text-base"
                >
                  <span className="tabular-nums">{button.label}</span>
                  {button.sublabel ? (
                    <span className="text-xs font-semibold tabular-nums text-slate-500">
                      {button.sublabel}
                    </span>
                  ) : null}
                </Button>
              ))}
            </div>

            <div className="relative space-y-2">
              <label htmlFor="cash-tendered" className="text-sm font-semibold text-slate-900">
                Cash received ({isUsd ? "USD" : "KHR"})
              </label>
              <Input
                ref={inputRef}
                id="cash-tendered"
                type="text"
                inputMode="none"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={isUsd ? "0.00" : "0"}
                value={tendered}
                onFocus={() => setNumpadOpen(true)}
                onChange={(event) => updateTendered(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setNumpadOpen(false);
                    return;
                  }

                  if (event.key === "Enter") submit();
                }}
                aria-invalid={fieldError ? true : undefined}
                className="h-12 border-2 border-slate-300 text-xl font-bold tabular-nums"
              />
              {fieldError ? <p className="text-sm font-medium text-red-700">{fieldError}</p> : null}

              {showNumpad ? (
                <div className="rounded-xl">
                  <TouchNumpad
                    value={tendered}
                    onChange={updateTendered}
                    onDone={closeNumpad}
                    allowDecimal={isUsd}
                    linkedRef={inputRef}
                  />
                </div>
              ) : null}
            </div>

            <div
              className={
                enough
                  ? "flex items-center justify-between gap-3 rounded-xl border-2 border-emerald-600 bg-emerald-50 p-3"
                  : "flex items-center justify-between gap-3 rounded-xl border-2 border-slate-200 bg-slate-50 p-3"
              }
              aria-live="polite"
            >
              <span className="font-semibold text-slate-900">Change due</span>
              <span className="text-right">
                <span className="block text-2xl font-extrabold tabular-nums text-slate-900">
                  {changeDisplay.primary}
                </span>
                <span className="block text-sm font-semibold tabular-nums text-slate-500">
                  {changeDisplay.secondary}
                </span>
              </span>
            </div>

          </div>
        )}
        </div>

        {showForm ? (
          <div className="flex shrink-0 items-center gap-3 border-t border-slate-200 bg-white px-5 py-3">
            <Button
              type="button"
              variant="outline"
              disabled={checkout.isPending}
              onClick={onClose}
              className="h-12 flex-1 border-2 border-slate-300 text-base font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!enough || checkout.isPending}
              onClick={submit}
              className="h-12 flex-[2] bg-emerald-700 text-base font-bold text-white hover:bg-emerald-800"
            >
              {checkout.isPending ? <Loader2 className="size-5 animate-spin" aria-hidden /> : null}
              {checkout.isPending ? "Processing..." : "Complete payment"}
            </Button>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
