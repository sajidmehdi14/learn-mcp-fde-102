# Step 05 notes


**Live MCP URL:** https://learn-mcp-step-05.sajidmehdi14.workers.dev/mcp (deployed in prompt 7)

The step 04 server, now with a business database: Neon Postgres (branch `step-05`), reached from the Worker with node-postgres (`pg`). Sign-in data stays in D1. The sales data starts as a messy spreadsheet and is normalized to third normal form by numbered migrations in `db/migrations/`.

## Neon branches

| Branch | Used by | How |
| --- | --- | --- |
| `step-05` | the deployed Worker | `DATABASE_URL` Worker secret; `npm run db:migrate:step05` (`.env.step-05`) |
| `dev` (from `step-05`) | local runs and experiments | `.dev.vars`; `npm run db:migrate:dev` |
| `test` (from `step-05`) | `npm test` | `.env.test`; wiped and migrated from scratch on every run, guarded by a marker table |

The connection strings went into the git-ignored files straight from `neonctl connection-string --pooled`, so no password was ever shown or pasted. Migrations and the seed use Neon's direct host (the pooled host without `-pooler`), because the migration lock and each migration's transaction need one real server session.

## The flat spreadsheet (migration 0001)

`staging.flat_sales`: 726 rows (366 orders, 2026-01-01 to 2026-12-30) for the demo company `org_demo`. One row per order line, with the customer's name, email and city and the product's name, category and price typed again on every row. Product, price and quantity are text, as in a spreadsheet. The data is generated with fixed arithmetic, not `random()`, so every branch gets the same rows and the tests can check exact totals.

The anomalies, shown on the dev branch (changes inside `BEGIN … ROLLBACK`):

| Anomaly | What happened |
| --- | --- |
| **Update** | Karachi Foods has two cities (Karachi, Hyderabad) and Lahore Mart two emails, because a change was typed on some rows only. Green Tea sits in two categories. Changing Karachi Foods' city means rewriting 30 rows (`UPDATE 30`). |
| **Insert** | Adding a new product (Pink Salt 800g) that nobody has ordered creates a fake order line with no order, customer or quantity. |
| **Delete** | Cancelling order SO-1366 deletes the only row for Quetta Corner Store and for Saffron 1g, so the business forgets a customer and a product. |

## Normalizing, one form at a time

### 1NF (migration 0002): one value per cell

- **Rule:** every cell holds one value of one type, and a key tells the rows apart.
- **What broke it:** five rows hold lists in `product_name`, `category`, `unit_price` and `quantity` (for example `"Sugar 1kg, Black Tea 950g"` with quantity `"20, 3"`); prices and quantities are text; there is no key.
- **Fix:** `staging.sales_1nf`, one row per product per order, with `numeric` prices and `integer` quantities and the key `(org_id, order_ref, product_name)`. The lists are split with `unnest()` over the four arrays side by side; a list of the wrong length would produce a NULL and stop the migration instead of guessing. 726 rows become **732 lines**.

### 2NF (migration 0003): every fact depends on the whole key

- **Rule:** with a key of several columns, every other column depends on all of it.
- **What broke it:** with the key `(org_id, order_ref, product_name)`, the order date and the customer's details depend only on `order_ref` (they repeat on each line of an order), and `category` depends only on `product_name`. Only `quantity` and `unit_price` depend on the whole key.
- **Fix:** `staging.orders_2nf` (key `org_id, order_ref`), `staging.products_2nf` (key `org_id, product_name`) and `staging.order_lines_2nf` (the whole key, with foreign keys to both).
- **A decision normalization forced:** a product table has room for one category, and Green Tea had two. We chose "Tea & Coffee". Any other conflict would have made the primary key refuse the insert.

### 3NF (migration 0004): nothing depends on a non-key column

- **Rule:** every fact depends on the key, the whole key and nothing but the key.
- **What broke it:** in `orders_2nf`, the customer's email and city depend on the customer's name, not on the order number. That's exactly how Karachi Foods got two cities. The category name was also typed on each product.
- **Fix:** the tables the server keeps, in `public`: `customers`, `categories`, `products`, `orders` and `order_items`, linked by IDs. Where old orders disagreed, the **most recent order wins**: Karachi Foods' city is now Hyderabad and Lahore Mart's email is the new one. (Where a customer *was* when an old order shipped would be a separate fact, a delivery address on the order.)
- **Result:** 13 customers, 6 categories, 15 products, 366 orders and 732 order items. The migration ends with a check that the line count and the revenue (PKR 4,778,160.80) match the 1NF table, and rolls back if they don't.

### The copy kept on purpose

`order_items.unit_price` repeats a price that `products.list_price` also holds, which 3NF would normally remove. It stays because it is a different fact: the price **charged on that sale**. Cooking oil went up 8% in July, so `Cooking Oil 1L` now lists at 669.60, while its earlier order lines keep 620.00. Without the copy, every old invoice would change whenever the catalog does.

### Every key starts with the company

Every table has `org_id`, every primary key starts with it (for example `(org_id, order_id)`), and every foreign key includes it (for example `(org_id, product_id) → products`). So an order line can't point at another company's product: Postgres refuses it with a foreign-key error, which a test checks. Two companies can also use the same order numbers and emails. Row-level security (step 6) will add a second lock on top.

### Constraints

`NOT NULL` on every required column; `CHECK` for quantity > 0, prices ≥ 0, non-blank names and a plausible email; `UNIQUE` for category, product and customer name, customer email and order number, each within a company. Foreign keys are indexed for the joins the tools will run.

## ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "has"
    products   ||--o{ order_items : "sold as"

    categories {
        text   org_id PK
        bigint category_id PK
        text   name "unique per company"
    }
    products {
        text    org_id PK
        bigint  product_id PK
        bigint  category_id FK
        text    name "unique per company"
        numeric list_price "today's catalog price"
    }
    customers {
        text   org_id PK
        bigint customer_id PK
        text   name "unique per company"
        text   email "unique per company"
        text   city
    }
    orders {
        text   org_id PK
        bigint order_id PK
        text   order_ref "unique per company"
        bigint customer_id FK
        date   order_date
    }
    order_items {
        text    org_id PK
        bigint  order_id PK, FK
        bigint  product_id PK, FK
        integer quantity "greater than 0"
        numeric unit_price "price charged, the copy on purpose"
    }
```

Every foreign key also includes `org_id`.

## Your own company's data

`npm run db:seed:<branch> -- --org <company ID>` copies the demo company into your company (`db/seed.ts`). It matches rows by their natural keys (category, product and customer names, emails, order numbers), never by ID, and running it twice adds nothing.

## Tests

`npm test` wipes the Neon `test` branch, applies every migration from scratch, then runs 103 tests in the Workers runtime and 6 migration-runner tests in Node. The schema tests check the counts and revenue after normalization, the one-city and one-category fixes, the price copy, the delete anomaly gone, each constraint (`23514`, `23505`, `23503`, `23502`), the cross-company foreign key, and the seed.
