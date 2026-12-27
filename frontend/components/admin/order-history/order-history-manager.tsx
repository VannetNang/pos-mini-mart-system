"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown,
  ChevronDown,
  Download,
  ImageOff,
  Layers,
  Loader2,
  Package,
  Search,
  TrendingUp,
  Trophy,
} from "lucide-react";
import { toast } from "sonner";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, ErrorBox, PageShell, Pager, SegmentedTabs } from "@/components/admin/common";
import { CashierCombobox } from "@/components/admin/cashier-combobox";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { errorMessage } from "@/lib/api/errors";
import { shiftDate } from "@/lib/dates";
import { formatKhr, formatUsd, todayInPhnomPenh } from "@/lib/format";
import { cashierOptionsQueryOptions } from "@/lib/query/admin";
import {
  fetchAllSoldProducts,
  soldProductsQueryOptions,
  type SoldProductsFilter,
} from "@/lib/query/sold-products";
import { cn } from "@/lib/utils";
import type { SoldProductChartItem, SoldProductsSort } from "@/types/admin";

export interface OrderHistoryInitialFilters {
  staffId: number | null;
  paymentMethod: "all" | "cash" | "khqr";
  dateFrom: string;
  dateTo: string;
  search: string;
  sort: SoldProductsSort;
  page: number;
}

type PeriodPreset = "today" | "week" | "month" | "all" | "custom";
type ChartMetric = "qty" | "revenue";

const PERIOD_PRESETS: { value: PeriodPreset; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "week", label: "This Week" },
  { value: "month", label: "This Month" },
  { value: "all", label: "All Time" },
  { value: "custom", label: "Custom Range" },
];

const METRIC_OPTIONS: { value: ChartMetric; label: string }[] = [
  { value: "qty", label: "Quantity" },
  { value: "revenue", label: "Revenue" },
];

const BRAND_SELECT_CLASS =
  "h-11 w-full cursor-pointer appearance-none rounded-lg border border-[#0d253f]/15 bg-white pl-3 pr-9 text-sm font-semibold text-[#0d253f] outline-none transition-colors hover:border-[#0096c7] focus:border-[#0096c7] focus:ring-2 focus:ring-[#4cc9f0]/40";

const BRAND_DATE_CLASS =
  "h-11 w-full min-w-0 cursor-pointer rounded-lg border border-[#0d253f]/15 bg-white px-3 text-sm font-semibold text-[#0d253f] outline-none transition-colors hover:border-[#0096c7] focus:border-[#0096c7] focus:ring-2 focus:ring-[#4cc9f0]/40 sm:w-[138px] sm:shrink-0";

function resolveRange(
  preset: PeriodPreset,
  customFrom: string,
  customTo: string,
  today: string,
): { from: string; to: string } {
  if (preset === "all") return { from: "", to: "" };
  if (preset === "today") return { from: today, to: today };
  if (preset === "month") return { from: `${today.slice(0, 8)}01`, to: today };

  if (preset === "week") {
    const parts = today.split("-").map(Number);
    const dow = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay();
    const diff = (dow + 6) % 7; // Monday = 0

    return { from: shiftDate(today, -diff), to: today };
  }

  const a = customFrom || today;
  const b = customTo || today;

  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

function BrandSelect({ className, children, ...props }: React.ComponentProps<"select">) {
  return (
    <div className={cn("relative shrink-0", className)}>
      <select {...props} className={BRAND_SELECT_CLASS}>
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-[#0096c7]"
        aria-hidden
      />
    </div>
  );
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function KpiCard({
  icon: Icon,
  label,
  loading,
  children,
}: {
  icon: typeof Package;
  label: string;
  loading: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="h-full rounded-xl border-2 border-slate-200 bg-white p-4" aria-busy={loading}>
      <p className="flex items-center gap-2 text-sm font-semibold text-slate-600">
        <Icon className="size-4 text-[#0096c7]" aria-hidden /> {label}
      </p>
      {loading ? (
        <div className="space-y-2 pt-1">
          <Skeleton className="h-7 w-28" />
          <Skeleton className="h-3.5 w-20" />
        </div>
      ) : (
        children
      )}
    </div>
  );
}

interface ChartTooltipItem {
  payload: { name: string; value: number; qty: number; revenue: number };
}

function ChartTooltip({
  active,
  payload,
  metric,
}: {
  active?: boolean;
  payload?: ChartTooltipItem[];
  metric: ChartMetric;
}) {
  const point = payload?.[0]?.payload;

  if (!active || !point) return null;

  return (
    <div className="rounded-lg border-2 border-slate-300 bg-white px-3 py-2 text-sm shadow-lg">
      <p className="font-semibold text-[#0d253f]">{point.name}</p>
      <p className="tabular-nums text-[#0096c7]">
        {metric === "qty" ? `Quantity: ${point.qty}` : `Revenue: ${formatUsd(point.revenue)}`}
      </p>
      <p className="tabular-nums text-[#0d253f]">
        {metric === "qty" ? `Revenue: ${formatUsd(point.revenue)}` : `Quantity: ${point.qty}`}
      </p>
    </div>
  );
}

function SortHeader({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-bold uppercase tracking-wide transition-colors hover:bg-[#4cc9f0]/20 hover:text-[#0d253f]",
        active ? "text-[#0d253f]" : "text-slate-600",
      )}
    >
      {label}
      <ArrowDown className={cn("size-3.5", active ? "text-[#0096c7]" : "text-slate-400")} aria-hidden />
    </button>
  );
}

function TableRowsSkeleton() {
  return (
    <>
      {Array.from({ length: 6 }).map((_, index) => (
        <tr key={index} className="border-t border-slate-200">
          <td className="px-4 py-3">
            <div className="flex items-center gap-3">
              <Skeleton className="size-10 shrink-0 rounded-lg" />
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-3 w-20" />
              </div>
            </div>
          </td>
          <td className="px-4 py-3">
            <Skeleton className="h-5 w-24 rounded-full" />
          </td>
          <td className="px-4 py-3">
            <div className="flex justify-end">
              <Skeleton className="h-5 w-12 rounded-full" />
            </div>
          </td>
          <td className="px-4 py-3">
            <div className="flex justify-end">
              <Skeleton className="h-4 w-10" />
            </div>
          </td>
          <td className="px-4 py-3">
            <div className="flex flex-col items-end gap-1.5">
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-3 w-20" />
            </div>
          </td>
        </tr>
      ))}
    </>
  );
}

function initialPreset(initial: OrderHistoryInitialFilters, today: string): PeriodPreset {
  if (!initial.dateFrom && !initial.dateTo) return "all";
  if (initial.dateFrom === today && initial.dateTo === today) return "today";

  return "custom";
}

export function OrderHistoryManager({ initial }: { initial: OrderHistoryInitialFilters }) {
  const pathname = usePathname();
  const today = todayInPhnomPenh();
  const [searchInput, setSearchInput] = useState(initial.search);
  const [staffId, setStaffId] = useState<number | null>(initial.staffId);
  const [paymentMethod, setPaymentMethod] = useState<"all" | "cash" | "khqr">(initial.paymentMethod);
  const [preset, setPreset] = useState<PeriodPreset>(() => initialPreset(initial, today));
  const [customFrom, setCustomFrom] = useState(initial.dateFrom || today);
  const [customTo, setCustomTo] = useState(initial.dateTo || today);
  const [sort, setSort] = useState<SoldProductsSort>(initial.sort);
  const [page, setPage] = useState(initial.page);
  const [metric, setMetric] = useState<ChartMetric>("qty");
  const [exporting, setExporting] = useState(false);

  const search = useDebouncedValue(searchInput.trim(), 250);
  const range = resolveRange(preset, customFrom, customTo, today);
  const rangeFrom = range.from;
  const rangeTo = range.to;

  const filter: SoldProductsFilter = {
    search,
    staffId,
    paymentMethod,
    dateFrom: rangeFrom,
    dateTo: rangeTo,
    sort,
    page,
  };

  const sold = useQuery(soldProductsQueryOptions(filter));
  const cashiers = useQuery(cashierOptionsQueryOptions());

  const rows = sold.data?.products ?? [];
  const pagination = sold.data?.pagination;
  const summary = sold.data?.summary;
  const charts = sold.data?.charts;
  const showSkeleton = sold.isPending || sold.isPlaceholderData;
  const kpiLoading = sold.isPending || sold.isFetching;

  // Keep the URL in sync so refresh and shared links keep the active filters.
  useEffect(() => {
    const params = new URLSearchParams();

    if (staffId !== null) params.set("staff_id", String(staffId));
    if (rangeFrom) params.set("date_from", rangeFrom);
    if (rangeTo) params.set("date_to", rangeTo);
    if (paymentMethod !== "all") params.set("payment_method", paymentMethod);
    if (search) params.set("search", search);
    if (sort !== "qty_desc") params.set("sort", sort);
    if (page > 1) params.set("page", String(page));

    const qs = params.toString();
    const next = `${pathname}${qs ? `?${qs}` : ""}`;

    if (`${window.location.pathname}${window.location.search}` !== next) {
      window.history.replaceState(null, "", next);
    }
  }, [staffId, paymentMethod, search, sort, page, rangeFrom, rangeTo, pathname]);

  async function exportCsv() {
    if (exporting) return;

    setExporting(true);

    try {
      const all = await fetchAllSoldProducts(filter);
      const header = [
        "Product Name",
        "SKU",
        "Category",
        "Qty Sold",
        "Orders Count",
        "Total Revenue (USD)",
        "Total Revenue (KHR)",
      ];
      const lines = all.map((row) =>
        [
          row.product_name,
          row.sku ?? "",
          row.category_name,
          String(row.total_qty_sold),
          String(row.orders_count),
          row.total_revenue_usd.toFixed(2),
          String(row.total_revenue_khr),
        ]
          .map(csvCell)
          .join(","),
      );
      const blob = new Blob([`\uFEFF${[header.join(","), ...lines].join("\r\n")}`], {
        type: "text/csv;charset=utf-8;",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");

      link.href = url;
      link.download = `sold-products-${today}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(errorMessage(error, "Could not export the CSV."));
    } finally {
      setExporting(false);
    }
  }

  const chartItems: SoldProductChartItem[] =
    metric === "qty" ? (charts?.top_products_qty ?? []) : (charts?.top_products_revenue ?? []);
  const chartRows = chartItems.map((item) => ({
    name: item.product_name,
    value: metric === "qty" ? item.total_qty_sold : item.total_revenue_usd,
    qty: item.total_qty_sold,
    revenue: item.total_revenue_usd,
  }));
  const categoryRows = charts?.category_share ?? [];
  const categoryTotal = categoryRows.reduce((sum, row) => sum + row.revenue, 0);
  const bestSeller = summary?.best_seller_qty ?? null;

  return (
    <PageShell
      title="Order History"
      description="See what sold and which products are the best sellers."
      actions={
        <Button
          type="button"
          variant="outline"
          disabled={exporting}
          onClick={() => void exportCsv()}
          className="h-11 border-2 border-[#0d253f]/20 bg-white font-semibold text-[#0d253f] hover:border-[#0096c7] hover:bg-[#4cc9f0]/15"
        >
          {exporting ? (
            <Loader2 className="size-4 animate-spin text-[#0096c7]" aria-hidden />
          ) : (
            <Download className="size-4 text-[#0096c7]" aria-hidden />
          )}
          {exporting ? "Exporting..." : "Export CSV"}
        </Button>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-center">
        <div className="relative w-full sm:col-span-2 lg:w-56 lg:flex-none">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#0096c7]"
            aria-hidden
          />
          <input
            type="search"
            value={searchInput}
            onChange={(event) => {
              setSearchInput(event.target.value);
              setPage(1);
            }}
            placeholder="Search product or SKU"
            aria-label="Search by product name or SKU"
            className="h-11 w-full rounded-lg border border-[#0d253f]/15 bg-white pl-9 pr-3 text-sm font-semibold text-[#0d253f] outline-none transition-colors placeholder:font-medium placeholder:text-slate-400 hover:border-[#0096c7] focus:border-[#0096c7] focus:ring-2 focus:ring-[#4cc9f0]/40"
          />
        </div>

        <CashierCombobox
          cashiers={cashiers.data ?? []}
          value={staffId}
          onChange={(next) => {
            setStaffId(next);
            setPage(1);
          }}
        />

        <BrandSelect
          aria-label="Payment method"
          value={paymentMethod}
          onChange={(event) => {
            setPaymentMethod(event.target.value as "all" | "cash" | "khqr");
            setPage(1);
          }}
          className="w-full sm:w-44"
        >
          <option value="all">All methods</option>
          <option value="cash">Cash</option>
          <option value="khqr">Bakong KHQR</option>
        </BrandSelect>

        <BrandSelect
          aria-label="History date range"
          value={preset}
          onChange={(event) => {
            setPreset(event.target.value as PeriodPreset);
            setPage(1);
          }}
          className="w-full sm:w-44"
        >
          {PERIOD_PRESETS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </BrandSelect>

        {preset === "custom" ? (
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 sm:flex sm:shrink-0 sm:flex-nowrap">
            <input
              type="date"
              aria-label="From date"
              value={customFrom}
              max={today}
              onChange={(event) => {
                if (!event.target.value) return;
                setCustomFrom(event.target.value);
                setPage(1);
              }}
              className={BRAND_DATE_CLASS}
            />
            <span className="text-sm font-semibold text-slate-500" aria-hidden>
              {"\u2013"}
            </span>
            <input
              type="date"
              aria-label="To date"
              value={customTo}
              max={today}
              onChange={(event) => {
                if (!event.target.value) return;
                setCustomTo(event.target.value);
                setPage(1);
              }}
              className={BRAND_DATE_CLASS}
            />
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard icon={Package} label="Total Units Sold" loading={kpiLoading}>
          <p className="mt-1 text-2xl font-extrabold tabular-nums text-[#0d253f]">
            {summary?.total_units_sold ?? 0}
          </p>
          <p className="mt-1 text-xs font-semibold text-slate-600">
            Across {summary?.orders_count ?? 0} {(summary?.orders_count ?? 0) === 1 ? "order" : "orders"}
          </p>
        </KpiCard>

        <KpiCard icon={TrendingUp} label="Total Revenue" loading={kpiLoading}>
          <p className="mt-1 text-2xl font-extrabold tabular-nums text-[#0d253f]">
            {formatUsd(summary?.total_revenue_usd ?? 0)}
          </p>
          <p className="mt-1 text-xs font-semibold tabular-nums text-slate-600">
            {formatKhr(summary?.total_revenue_khr ?? 0)}
          </p>
        </KpiCard>

        <KpiCard icon={Layers} label="Unique Products Sold" loading={kpiLoading}>
          <p className="mt-1 text-2xl font-extrabold tabular-nums text-[#0d253f]">
            {summary?.unique_products_sold ?? 0}
          </p>
          <p className="mt-1 text-xs font-semibold text-slate-600">Products with sales</p>
        </KpiCard>

        <KpiCard icon={Trophy} label="Best Seller" loading={kpiLoading}>
          <p className="mt-1 truncate text-2xl font-extrabold text-[#0d253f]">
            {bestSeller ? bestSeller.product_name : "\u2014"}
          </p>
          <p className="mt-1 text-xs font-semibold tabular-nums text-slate-600">
            {bestSeller
              ? `${bestSeller.total_qty_sold} units \u00b7 ${formatUsd(bestSeller.total_revenue_usd)}`
              : "No sales yet"}
          </p>
        </KpiCard>
      </div>

      {sold.isError ? <ErrorBox error={sold.error} onRetry={() => void sold.refetch()} /> : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card
          title="Top 10 best-selling products"
          className="lg:col-span-2"
          action={
            <SegmentedTabs
              label="Chart metric"
              value={metric}
              onChange={setMetric}
              options={METRIC_OPTIONS}
            />
          }
        >
          <div
            className="h-80 w-full min-w-0"
            role="img"
            aria-label={`Top 10 best-selling products by ${metric === "qty" ? "quantity" : "revenue"}`}
          >
            {sold.isPending ? (
              <Skeleton className="h-full w-full rounded-lg" />
            ) : chartRows.length === 0 ? (
              <p className="flex h-full items-center justify-center text-sm text-slate-600">
                No sales data for these filters.
              </p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={chartRows}
                  layout="vertical"
                  margin={{ top: 4, right: 16, bottom: 0, left: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#cbd5e1" horizontal={false} />
                  <XAxis
                    type="number"
                    allowDecimals={metric === "revenue"}
                    tickFormatter={(value: number) =>
                      metric === "revenue" ? `$${value}` : String(value)
                    }
                    tick={{ fill: "#334155", fontSize: 12 }}
                  />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={116}
                    tickFormatter={(value: string) =>
                      value.length > 16 ? `${value.slice(0, 15)}\u2026` : value
                    }
                    tick={{ fill: "#334155", fontSize: 11 }}
                  />
                  <Tooltip content={<ChartTooltip metric={metric} />} cursor={{ fill: "#f4f7fa" }} />
                  <Bar
                    dataKey="value"
                    fill="#0096c7"
                    radius={[0, 4, 4, 0]}
                    maxBarSize={22}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </Card>

        <Card title="Sales by category">
          {sold.isPending ? (
            <div className="space-y-3">
              {Array.from({ length: 4 }).map((_, index) => (
                <Skeleton key={index} className="h-10 w-full rounded-lg" />
              ))}
            </div>
          ) : categoryRows.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-600">No category sales yet.</p>
          ) : (
            <div className="space-y-3">
              {categoryRows.map((row) => {
                const share = categoryTotal > 0 ? Math.round((row.revenue / categoryTotal) * 100) : 0;

                return (
                  <div key={row.category_id ?? "none"}>
                    <div className="flex items-center justify-between gap-3 text-sm">
                      <span className="truncate font-semibold text-[#0d253f]">{row.name}</span>
                      <span className="shrink-0 font-bold tabular-nums text-[#0d253f]">
                        {formatUsd(row.revenue)}{" "}
                        <span className="text-xs font-semibold text-slate-600">({share}%)</span>
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full bg-[#0096c7]"
                        style={{ width: `${share}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      <div className="max-w-full overflow-x-auto overscroll-x-contain rounded-xl border-2 border-slate-200 bg-white">
        <table className="w-full min-w-[52rem] text-left text-sm" aria-busy={showSkeleton}>
          <thead className="border-b-2 border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-600">
            <tr>
              <th className="px-4 py-3">Product</th>
              <th className="px-4 py-3">Category</th>
              <th className="px-4 py-3 text-right">
                <SortHeader
                  label="Qty Sold"
                  active={sort === "qty_desc"}
                  onClick={() => {
                    setSort("qty_desc");
                    setPage(1);
                  }}
                />
              </th>
              <th className="px-4 py-3 text-right">Orders</th>
              <th className="px-4 py-3 text-right">
                <SortHeader
                  label="Revenue"
                  active={sort === "revenue_desc"}
                  onClick={() => {
                    setSort("revenue_desc");
                    setPage(1);
                  }}
                />
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {showSkeleton ? (
              <TableRowsSkeleton />
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-10 text-center text-slate-600">
                  No sales match these filters.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.product_id} className="text-[#0d253f] transition-colors hover:bg-[#f4f7fa]">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-100 text-slate-400">
                        {row.image_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={row.image_url} alt="" className="size-full object-cover" />
                        ) : (
                          <ImageOff className="size-4" aria-hidden />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate font-semibold">{row.product_name}</p>
                        <p className="text-xs tabular-nums text-slate-600">
                          {row.sku ? row.sku : "No SKU"}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="rounded-full bg-[#4cc9f0]/25 px-2.5 py-0.5 text-xs font-bold text-[#0d253f]">
                      {row.category_name}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <span className="inline-flex min-w-12 justify-center rounded-full bg-[#0096c7] px-2.5 py-0.5 text-sm font-extrabold tabular-nums text-white">
                      {row.total_qty_sold}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-700">
                    {row.orders_count}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    <p className="font-bold">{formatUsd(row.total_revenue_usd)}</p>
                    <p className="text-xs text-slate-600">{formatKhr(row.total_revenue_khr)}</p>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Pager
        pagination={pagination}
        fetching={sold.isFetching}
        onPage={setPage}
        noun="products"
      />
    </PageShell>
  );
}
