import { FilterBarSkeleton, PageHeaderSkeleton, TableSkeleton } from "@/components/shared/skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function AdminOrderHistoryLoading() {
  return (
    <div className="space-y-5 px-4 py-6 pr-6 md:px-6" aria-busy="true" aria-label="Loading order history">
      <PageHeaderSkeleton />
      <FilterBarSkeleton count={4} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="rounded-xl border-2 border-slate-200 bg-white p-4">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="mt-3 h-8 w-24" />
          </div>
        ))}
      </div>
      <TableSkeleton rows={5} columns={5} withFilters={false} />
    </div>
  );
}
