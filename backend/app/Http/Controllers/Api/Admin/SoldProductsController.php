<?php

namespace App\Http\Controllers\Api\Admin;

use App\Http\Controllers\Controller;
use App\Models\Order;
use App\Support\BusinessTime;
use Illuminate\Database\Query\Builder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * Admin "Order History" / Sold Products report: completed order lines
 * aggregated per product, with the same filters as the Orders list.
 * Routes are behind the `admin` middleware.
 */
class SoldProductsController extends Controller
{
    private const SORTS = ['qty_desc', 'revenue_desc', 'name_asc'];

    /** GET /admin/sold-products */
    public function index(Request $request): JsonResponse
    {
        $filters = $this->filters($request);
        $rate = $this->exchangeRate();

        $base = $this->baseQuery($filters);
        $page = max(1, $request->integer('page', 1));
        $perPage = $request->integer('per_page', 15);

        $summaryRow = (clone $base)
            ->selectRaw(
                'COALESCE(SUM(op.quantity), 0) as units, '
                . 'COALESCE(SUM(op.quantity * op.price_at_sale), 0) as revenue, '
                . 'COUNT(DISTINCT p.id) as products, '
                . 'COUNT(DISTINCT o.id) as orders'
            )
            ->first();

        $units = (int) ($summaryRow->units ?? 0);
        $revenue = round((float) ($summaryRow->revenue ?? 0), 2);
        $total = (int) ($summaryRow->products ?? 0);
        $ordersCount = (int) ($summaryRow->orders ?? 0);

        $bestSellerQty = $this->grouped($filters, 'qty_desc')->limit(1)->get()->first();
        $bestSellerRevenue = $this->grouped($filters, 'revenue_desc')->limit(1)->get()->first();

        $lastPage = max(1, (int) ceil($total / $perPage));
        $rows = $this->grouped($filters, $filters['sort'])
            ->forPage($page, $perPage)
            ->get()
            ->map(fn ($row) => $this->presentRow($row, $rate))
            ->all();

        return $this->ok([
            'exchange_rate' => $rate,
            'products' => $rows,
            'pagination' => [
                'current_page' => $page,
                'last_page' => $lastPage,
                'per_page' => $perPage,
                'total' => $total,
                'from' => $total > 0 ? (($page - 1) * $perPage) + 1 : null,
                'to' => $total > 0 ? min($total, $page * $perPage) : null,
            ],
            'summary' => [
                'total_units_sold' => $units,
                'total_revenue_usd' => $revenue,
                'total_revenue_khr' => (int) round($revenue * $rate),
                'unique_products_sold' => $total,
                'orders_count' => $ordersCount,
                'best_seller_qty' => $bestSellerQty ? $this->presentTop($bestSellerQty, $rate) : null,
                'best_seller_revenue' => $bestSellerRevenue ? $this->presentTop($bestSellerRevenue, $rate) : null,
            ],
            'charts' => [
                'top_products_qty' => $this->grouped($filters, 'qty_desc')
                    ->limit(10)
                    ->get()
                    ->map(fn ($row) => $this->presentTop($row, $rate))
                    ->all(),
                'top_products_revenue' => $this->grouped($filters, 'revenue_desc')
                    ->limit(10)
                    ->get()
                    ->map(fn ($row) => $this->presentTop($row, $rate))
                    ->all(),
                'category_share' => $this->categoryShare($filters, $rate),
            ],
        ], 'Sold products retrieved successfully.');
    }

    /** GET /admin/sold-products/export (CSV, same filters as the list). */
    public function export(Request $request): StreamedResponse
    {
        $filters = $this->filters($request);
        $rate = $this->exchangeRate();

        $rows = $this->grouped($filters, $filters['sort'])
            ->get()
            ->map(fn ($row) => $this->presentRow($row, $rate));

        $filename = 'sold-products-' . BusinessTime::now()->format('Y-m-d') . '.csv';

        return response()->streamDownload(function () use ($rows) {
            echo "Product Name,SKU,Category,Qty Sold,Orders Count,Total Revenue (USD),Total Revenue (KHR)\r\n";

            foreach ($rows as $row) {
                echo implode(',', array_map($this->csvCell(...), [
                    (string) $row['product_name'],
                    (string) ($row['sku'] ?? ''),
                    (string) $row['category_name'],
                    (string) $row['total_qty_sold'],
                    (string) $row['orders_count'],
                    number_format($row['total_revenue_usd'], 2, '.', ''),
                    (string) $row['total_revenue_khr'],
                ])) . "\r\n";
            }
        }, $filename, [
            'Content-Type' => 'text/csv; charset=UTF-8',
        ]);
    }

    // ------------------------------------------------------------------

    /** @return array{search: ?string, staff_id: ?int, payment_method: ?string, date_from: ?string, date_to: ?string, range: ?string, category_id: ?int, sort: string} */
    private function filters(Request $request): array
    {
        $validated = $request->validate([
            'search' => ['nullable', 'string', 'max:100'],
            'staff_id' => ['nullable', 'integer'],
            'user_id' => ['nullable', 'integer'],
            'payment_method' => ['nullable', 'in:all,cash,khqr'],
            'date_from' => ['nullable', 'date_format:Y-m-d'],
            'date_to' => ['nullable', 'date_format:Y-m-d'],
            'range' => ['nullable', 'in:today,week,month,all,custom'],
            'category_id' => ['nullable', 'integer'],
            'sort' => ['nullable', 'in:' . implode(',', self::SORTS)],
        ]);

        $search = isset($validated['search']) ? trim((string) $validated['search']) : null;
        $payment = $validated['payment_method'] ?? null;
        $sort = $validated['sort'] ?? 'qty_desc';

        return [
            'search' => $search === '' ? null : $search,
            'staff_id' => isset($validated['staff_id'])
                ? (int) $validated['staff_id']
                : (isset($validated['user_id']) ? (int) $validated['user_id'] : null),
            'payment_method' => in_array($payment, ['cash', 'khqr'], true) ? $payment : null,
            'date_from' => $validated['date_from'] ?? null,
            'date_to' => $validated['date_to'] ?? null,
            'range' => $validated['range'] ?? null,
            'category_id' => isset($validated['category_id']) ? (int) $validated['category_id'] : null,
            'sort' => in_array($sort, self::SORTS, true) ? $sort : 'qty_desc',
        ];
    }

    /** @param array<string, mixed> $filters */
    private function baseQuery(array $filters): Builder
    {
        $query = DB::table('order_product as op')
            ->join('orders as o', 'o.id', '=', 'op.order_id')
            ->join('products as p', 'p.id', '=', 'op.product_id')
            ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
            ->where('o.status', Order::STATUS_COMPLETED);

        if ($filters['search'] !== null) {
            $like = '%' . $filters['search'] . '%';
            $query->where(function (Builder $q) use ($like) {
                $q->where('p.name', 'like', $like)
                    ->orWhere('p.sku', 'like', $like)
                    ->orWhere('p.barcode', 'like', $like);
            });
        }

        if ($filters['staff_id'] !== null) {
            $query->where('o.user_id', $filters['staff_id']);
        }

        if ($filters['payment_method'] !== null) {
            $query->where('o.payment_method', $filters['payment_method']);
        }

        if ($filters['category_id'] !== null) {
            $query->where('p.category_id', $filters['category_id']);
        }

        $this->applyDateRange($query, $filters);

        return $query;
    }

    /** @param array<string, mixed> $filters */
    private function applyDateRange(Builder $query, array $filters): void
    {
        $dateFrom = $filters['date_from'];
        $dateTo = $filters['date_to'];
        $range = $filters['range'];

        if ($dateFrom !== null || $dateTo !== null) {
            $start = $dateFrom !== null
                ? BusinessTime::dayRange(BusinessTime::parseDate($dateFrom))[0]
                : BusinessTime::dayRange(BusinessTime::parseDate($dateTo))[0];
            $end = $dateTo !== null
                ? BusinessTime::dayRange(BusinessTime::parseDate($dateTo))[1]
                : BusinessTime::dayRange(BusinessTime::parseDate($dateFrom))[1];

            $query->whereBetween('o.paid_at', [$start, $end]);

            return;
        }

        if (in_array($range, ['today', 'week', 'month'], true)) {
            $bounds = BusinessTime::periodRange($range === 'today' ? 'day' : $range);

            if ($bounds !== null) {
                $query->whereBetween('o.paid_at', [$bounds[0], $bounds[1]]);
            }
        }
    }

    /** @param array<string, mixed> $filters */
    private function grouped(array $filters, string $sort): Builder
    {
        $query = $this->baseQuery($filters)
            ->groupBy('p.id', 'p.name', 'p.sku', 'p.image_url', 'c.name')
            ->selectRaw(
                'p.id as product_id, p.name as product_name, p.sku as sku, '
                . 'c.name as category_name, p.image_url as image_url, '
                . 'SUM(op.quantity) as total_qty_sold, '
                . 'SUM(op.quantity * op.price_at_sale) as total_revenue_usd, '
                . 'COUNT(DISTINCT o.id) as orders_count'
            );

        return match ($sort) {
            'revenue_desc' => $query->orderByDesc('total_revenue_usd')->orderBy('p.id'),
            'name_asc' => $query->orderBy('p.name')->orderBy('p.id'),
            default => $query->orderByDesc('total_qty_sold')->orderBy('p.id'),
        };
    }

    /** @param array<string, mixed> $filters */
    private function categoryShare(array $filters, float $rate): array
    {
        return $this->baseQuery($filters)
            ->groupBy('c.id', 'c.name')
            ->selectRaw(
                "c.id as category_id, COALESCE(c.name, 'Uncategorized') as name, "
                . 'SUM(op.quantity) as quantity_sold, '
                . 'SUM(op.quantity * op.price_at_sale) as revenue'
            )
            ->orderByDesc('revenue')
            ->orderBy('name')
            ->get()
            ->map(function ($row) use ($rate) {
                $revenue = round((float) $row->revenue, 2);

                return [
                    'category_id' => $row->category_id !== null ? (int) $row->category_id : null,
                    'name' => $row->name,
                    'quantity_sold' => (int) $row->quantity_sold,
                    'revenue' => $revenue,
                    'revenue_khr' => (int) round($revenue * $rate),
                ];
            })
            ->all();
    }

    private function presentRow(object $row, float $rate): array
    {
        $qty = (int) $row->total_qty_sold;
        $revenue = round((float) $row->total_revenue_usd, 2);

        return [
            'product_id' => (int) $row->product_id,
            'product_name' => $row->product_name,
            'sku' => $row->sku,
            'category_name' => $row->category_name ?? 'Uncategorized',
            'image_url' => $row->image_url,
            'total_qty_sold' => $qty,
            'total_revenue_usd' => $revenue,
            'total_revenue_khr' => (int) round($revenue * $rate),
            'orders_count' => (int) $row->orders_count,
            'avg_unit_price' => $qty > 0 ? round($revenue / $qty, 2) : 0.0,
        ];
    }

    private function presentTop(object $row, float $rate): array
    {
        $revenue = round((float) $row->total_revenue_usd, 2);

        return [
            'product_id' => (int) $row->product_id,
            'product_name' => $row->product_name,
            'sku' => $row->sku,
            'image_url' => $row->image_url,
            'total_qty_sold' => (int) $row->total_qty_sold,
            'total_revenue_usd' => $revenue,
            'total_revenue_khr' => (int) round($revenue * $rate),
        ];
    }

    private function exchangeRate(): float
    {
        $rate = (float) config('pos.khr_per_usd', 4100);

        return $rate > 0 ? $rate : 4100.0;
    }

    /** Quote a CSV cell only when it contains a comma, quote or line break. */
    private function csvCell(string $value): string
    {
        return preg_match('/[",\r\n]/', $value) ? '"' . str_replace('"', '""', $value) . '"' : $value;
    }
}
