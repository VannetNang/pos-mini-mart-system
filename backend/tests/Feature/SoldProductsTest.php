<?php

namespace Tests\Feature;

use App\Models\Category;
use App\Models\Product;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Laravel\Sanctum\Sanctum;
use Tests\Support\MakesOrders;
use Tests\TestCase;

/**
 * GET /admin/sold-products + /admin/sold-products/export
 * "Now" is Wed 2026-12-16 15:00 in Phnom Penh (UTC+7).
 */
class SoldProductsTest extends TestCase
{
    use RefreshDatabase, MakesOrders;

    private User $admin;
    private User $ann;
    private User $bob;
    private Product $latte;   // 5.00, Drinks, SKU LAT-1
    private Product $muffin;  // 2.00, Bakery, SKU MUF-1
    private Product $mystery; // 1.00, no category, SKU MYS-1

    protected function setUp(): void
    {
        parent::setUp();

        $this->travelTo(Carbon::parse('2026-12-16 15:00:00', 'Asia/Phnom_Penh')->utc());

        $this->admin = User::factory()->admin()->create();
        $this->ann = User::factory()->create(['name' => 'Ann']);
        $this->bob = User::factory()->create(['name' => 'Bob']);

        $drinks = Category::factory()->create(['name' => 'Drinks']);
        $bakery = Category::factory()->create(['name' => 'Bakery']);

        $this->latte = Product::factory()->create([
            'name' => 'Latte', 'sku' => 'LAT-1', 'price' => 5, 'category_id' => $drinks->id, 'stock_quantity' => 100,
        ]);
        $this->muffin = Product::factory()->create([
            'name' => 'Muffin', 'sku' => 'MUF-1', 'price' => 2, 'category_id' => $bakery->id, 'stock_quantity' => 100,
        ]);
        $this->mystery = Product::factory()->create([
            'name' => 'Mystery', 'sku' => 'MYS-1', 'price' => 1, 'category_id' => null, 'stock_quantity' => 100,
        ]);

        // today 09:00 cash Ann: latte x2 (10)
        $this->makeOrder($this->ann, [[$this->latte, 2]], 'cash', Carbon::parse('2026-12-16 09:00', 'Asia/Phnom_Penh'));
        // today 12:00 khqr Bob: muffin x5 (10)
        $this->makeOrder($this->bob, [[$this->muffin, 5]], 'khqr', Carbon::parse('2026-12-16 12:00', 'Asia/Phnom_Penh'));
        // Monday this week cash Ann: mystery x10 + latte x1 (15)
        $this->makeOrder($this->ann, [[$this->mystery, 10], [$this->latte, 1]], 'cash', Carbon::parse('2026-12-14 10:00', 'Asia/Phnom_Penh'));
        // earlier this month cash Bob: muffin x10 (20)
        $this->makeOrder($this->bob, [[$this->muffin, 10]], 'cash', Carbon::parse('2026-12-02 10:00', 'Asia/Phnom_Penh'));
        // last month cash Ann: latte x4 (20)
        $this->makeOrder($this->ann, [[$this->latte, 4]], 'cash', Carbon::parse('2026-11-20 10:00', 'Asia/Phnom_Penh'));
        // never counted: cancelled and pending
        $this->makeOrder($this->ann, [[$this->latte, 50]], 'khqr', null, 'cancelled');
        $this->makeOrder($this->ann, [[$this->latte, 50]], 'khqr', null, 'pending');
    }

    public function test_sold_products_is_admin_only(): void
    {
        $this->getJson('/api/admin/sold-products')->assertUnauthorized();
        $this->getJson('/api/admin/sold-products/export')->assertUnauthorized();

        Sanctum::actingAs($this->ann);
        $this->getJson('/api/admin/sold-products')->assertForbidden();
        $this->getJson('/api/admin/sold-products/export')->assertForbidden();
    }

    public function test_aggregates_products_and_summary_for_all_time(): void
    {
        Sanctum::actingAs($this->admin);

        $r = $this->getJson('/api/admin/sold-products')->assertOk();

        // default sort: qty desc (Muffin 15, Mystery 10, Latte 7)
        $r->assertJsonPath('data.products.0.product_name', 'Muffin')
            ->assertJsonPath('data.products.0.sku', 'MUF-1')
            ->assertJsonPath('data.products.0.category_name', 'Bakery')
            ->assertJsonPath('data.products.0.total_qty_sold', 15)
            ->assertJsonPath('data.products.0.total_revenue_usd', 30)
            ->assertJsonPath('data.products.0.total_revenue_khr', 123000)
            ->assertJsonPath('data.products.0.orders_count', 2)
            ->assertJsonPath('data.products.0.avg_unit_price', 2)
            ->assertJsonPath('data.products.1.product_name', 'Mystery')
            ->assertJsonPath('data.products.1.category_name', 'Uncategorized')
            ->assertJsonPath('data.products.2.product_name', 'Latte')
            ->assertJsonPath('data.products.2.total_qty_sold', 7)
            ->assertJsonPath('data.products.2.total_revenue_usd', 35)
            ->assertJsonPath('data.products.2.orders_count', 3)
            ->assertJsonPath('data.pagination.total', 3)
            ->assertJsonPath('data.exchange_rate', 4100)
            // KPIs
            ->assertJsonPath('data.summary.total_units_sold', 32)
            ->assertJsonPath('data.summary.total_revenue_usd', 75)
            ->assertJsonPath('data.summary.total_revenue_khr', 307500)
            ->assertJsonPath('data.summary.unique_products_sold', 3)
            ->assertJsonPath('data.summary.orders_count', 5)
            ->assertJsonPath('data.summary.best_seller_qty.product_name', 'Muffin')
            ->assertJsonPath('data.summary.best_seller_qty.total_qty_sold', 15)
            ->assertJsonPath('data.summary.best_seller_revenue.product_name', 'Latte')
            ->assertJsonPath('data.summary.best_seller_revenue.total_revenue_usd', 35)
            // charts
            ->assertJsonCount(3, 'data.charts.top_products_qty')
            ->assertJsonPath('data.charts.top_products_qty.0.product_name', 'Muffin')
            ->assertJsonPath('data.charts.top_products_revenue.0.product_name', 'Latte')
            ->assertJsonPath('data.charts.category_share.0.name', 'Drinks')
            ->assertJsonPath('data.charts.category_share.0.revenue', 35)
            ->assertJsonPath('data.charts.category_share.1.name', 'Bakery')
            ->assertJsonPath('data.charts.category_share.2.name', 'Uncategorized');
    }

    public function test_filters_by_staff_payment_method_date_search_and_category(): void
    {
        Sanctum::actingAs($this->admin);

        // staff filter: Ann sold Latte (2+1+4=7) and Mystery (10)
        $this->getJson("/api/admin/sold-products?staff_id={$this->ann->id}")
            ->assertOk()
            ->assertJsonPath('data.summary.total_units_sold', 17)
            ->assertJsonCount(2, 'data.products');

        // staff filter: Bob sold only Muffin (5+10=15)
        $this->getJson("/api/admin/sold-products?staff_id={$this->bob->id}")
            ->assertOk()
            ->assertJsonPath('data.summary.total_units_sold', 15)
            ->assertJsonCount(1, 'data.products')
            ->assertJsonPath('data.products.0.product_name', 'Muffin');

        // payment method filter: khqr only muffin x5
        $this->getJson('/api/admin/sold-products?payment_method=khqr')
            ->assertOk()
            ->assertJsonPath('data.summary.total_units_sold', 5)
            ->assertJsonPath('data.summary.total_revenue_usd', 10)
            ->assertJsonCount(1, 'data.products')
            ->assertJsonPath('data.products.0.product_name', 'Muffin')
            ->assertJsonPath('data.products.0.orders_count', 1);

        // date range: only 2026-12-16 (latte x2, muffin x5)
        $this->getJson('/api/admin/sold-products?date_from=2026-12-16&date_to=2026-12-16')
            ->assertOk()
            ->assertJsonPath('data.summary.total_units_sold', 7)
            ->assertJsonPath('data.summary.total_revenue_usd', 20)
            ->assertJsonCount(2, 'data.products');

        // range preset: week (Mon 12-14 .. today)
        $this->getJson('/api/admin/sold-products?range=week')
            ->assertOk()
            ->assertJsonPath('data.summary.total_units_sold', 18)
            ->assertJsonPath('data.summary.total_revenue_usd', 35);

        // search by product name and by SKU
        $this->getJson('/api/admin/sold-products?search=muf')
            ->assertOk()
            ->assertJsonCount(1, 'data.products')
            ->assertJsonPath('data.products.0.product_name', 'Muffin');
        $this->getJson('/api/admin/sold-products?search=LAT')
            ->assertOk()
            ->assertJsonCount(1, 'data.products')
            ->assertJsonPath('data.products.0.product_name', 'Latte');

        // category filter
        $this->getJson('/api/admin/sold-products?category_id=' . $this->latte->category_id)
            ->assertOk()
            ->assertJsonCount(1, 'data.products')
            ->assertJsonPath('data.products.0.product_name', 'Latte');

        // no matches -> empty 200
        $this->getJson('/api/admin/sold-products?date_from=2020-01-01&date_to=2020-01-01')
            ->assertOk()
            ->assertJsonCount(0, 'data.products')
            ->assertJsonPath('data.summary.total_units_sold', 0)
            ->assertJsonPath('data.summary.best_seller_qty', null);
    }

    public function test_sorting(): void
    {
        Sanctum::actingAs($this->admin);

        $this->getJson('/api/admin/sold-products?sort=revenue_desc')
            ->assertOk()
            ->assertJsonPath('data.products.0.product_name', 'Latte')
            ->assertJsonPath('data.products.1.product_name', 'Muffin')
            ->assertJsonPath('data.products.2.product_name', 'Mystery');

        $this->getJson('/api/admin/sold-products?sort=name_asc')
            ->assertOk()
            ->assertJsonPath('data.products.0.product_name', 'Latte')
            ->assertJsonPath('data.products.1.product_name', 'Muffin')
            ->assertJsonPath('data.products.2.product_name', 'Mystery');

        $this->getJson('/api/admin/sold-products?sort=bogus')->assertStatus(422);
    }

    public function test_csv_export_uses_the_same_filters(): void
    {
        Sanctum::actingAs($this->admin);

        $response = $this->getJson('/api/admin/sold-products/export?payment_method=khqr')->assertOk();
        $response->assertHeader('content-type', 'text/csv; charset=UTF-8');

        $csv = $response->streamedContent();
        $lines = array_values(array_filter(explode("\n", trim($csv))));

        $this->assertSame('Product Name,SKU,Category,Qty Sold,Orders Count,Total Revenue (USD),Total Revenue (KHR)', trim($lines[0]));
        $this->assertCount(2, $lines);
        $this->assertSame('Muffin,MUF-1,Bakery,5,1,10.00,41000', trim($lines[1]));

        // all products, sorted by qty desc by default
        $all = $this->getJson('/api/admin/sold-products/export')->assertOk()->streamedContent();
        $allLines = array_values(array_filter(explode("\n", trim($all))));
        $this->assertCount(4, $allLines);
        $this->assertStringStartsWith('Muffin,MUF-1,Bakery,15,2,30.00,123000', $allLines[1]);
    }
}
