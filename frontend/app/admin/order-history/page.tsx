import type { Metadata } from "next";
import {
  OrderHistoryManager,
  type OrderHistoryInitialFilters,
} from "@/components/admin/order-history/order-history-manager";
import type { SoldProductsSort } from "@/types/admin";

export const metadata: Metadata = { title: "Order History" };

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const SORTS: SoldProductsSort[] = ["qty_desc", "revenue_desc", "name_asc"];

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function AdminOrderHistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;

  const staffRaw = Number(first(params.staff_id));
  const staffId = Number.isInteger(staffRaw) && staffRaw > 0 ? staffRaw : null;

  const rawFrom = first(params.date_from) ?? "";
  const rawTo = first(params.date_to) ?? "";
  const dateFrom = YMD.test(rawFrom) ? rawFrom : "";
  const dateTo = YMD.test(rawTo) ? rawTo : "";

  const rawMethod = first(params.payment_method);
  const paymentMethod = rawMethod === "cash" || rawMethod === "khqr" ? rawMethod : "all";

  const rawSort = first(params.sort) as SoldProductsSort | undefined;
  const sort = rawSort && SORTS.includes(rawSort) ? rawSort : "qty_desc";

  const pageRaw = Number(first(params.page));
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;

  const initial: OrderHistoryInitialFilters = {
    staffId,
    paymentMethod,
    dateFrom,
    dateTo,
    search: first(params.search) ?? "",
    sort,
    page,
  };

  return <OrderHistoryManager initial={initial} />;
}
