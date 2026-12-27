import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import type { QueryValue } from "@/lib/api/query-string";
import type { PaymentMethod } from "@/types/order";
import type { SoldProductRow, SoldProductsPage, SoldProductsSort } from "@/types/admin";

export const SOLD_PRODUCTS_PAGE_SIZE = 15;

export interface SoldProductsFilter {
  /** Product name / SKU / barcode search, or "". */
  search: string;
  /** Admin cashier filter, or null for all staff. */
  staffId: number | null;
  paymentMethod: PaymentMethod | "all";
  /** Inclusive Y-m-d range start, or "". */
  dateFrom: string;
  /** Inclusive Y-m-d range end, or "". */
  dateTo: string;
  sort: SoldProductsSort;
  page: number;
}

export function soldProductsQuery(filter: SoldProductsFilter): Record<string, QueryValue> {
  return {
    search: filter.search.trim() || undefined,
    staff_id: filter.staffId ?? undefined,
    payment_method: filter.paymentMethod === "all" ? undefined : filter.paymentMethod,
    date_from: filter.dateFrom || undefined,
    date_to: filter.dateTo || undefined,
    sort: filter.sort,
    page: filter.page,
    per_page: SOLD_PRODUCTS_PAGE_SIZE,
  };
}

export function soldProductsQueryOptions(filter: SoldProductsFilter) {
  return queryOptions({
    queryKey: ["sold-products", soldProductsQuery(filter)] as const,
    queryFn: ({ signal }) =>
      api<SoldProductsPage>("admin/sold-products", { query: soldProductsQuery(filter), signal }),
    placeholderData: keepPreviousData,
  });
}

const EXPORT_PAGE_SIZE = 100;

/** Every aggregated product row matching a filter, page by page, for the CSV export. */
export async function fetchAllSoldProducts(
  filter: SoldProductsFilter,
  signal?: AbortSignal,
): Promise<SoldProductRow[]> {
  const all: SoldProductRow[] = [];
  let page = 1;
  let lastPage = 1;

  do {
    const result = await api<SoldProductsPage>("admin/sold-products", {
      query: { ...soldProductsQuery({ ...filter, page }), per_page: EXPORT_PAGE_SIZE },
      signal,
    });

    all.push(...result.products);
    lastPage = result.pagination.last_page;
    page += 1;
  } while (page <= lastPage);

  return all;
}
