-- 0001: the flat sales spreadsheet, loaded as it arrived.
--
-- Stockroom's customers send their sales history as one big spreadsheet: one row per order line,
-- with the customer's details and the product's details typed again on every row. This migration
-- loads a year of it (2026) for a demo distributor, "org_demo", so we can see what goes wrong with
-- this shape before we normalize it (migrations 0002 to 0004).
--
-- It lives in its own schema, "staging", because it is raw input, not the design we keep.

CREATE SCHEMA staging;

-- Like a spreadsheet: no primary key, no foreign keys, and the product, price and quantity
-- columns are text, because a cell can hold anything (including "two products in one cell").
-- The only rule is org_id: every business row belongs to a company, even raw imports.
CREATE TABLE staging.flat_sales (
  org_id         text NOT NULL,  -- the company this spreadsheet belongs to
  sheet_row      integer,        -- the row number in the original spreadsheet (row 1 is the header)
  order_ref      text,           -- the order number, e.g. SO-1001
  order_date     date,
  customer_name  text,
  customer_email text,
  customer_city  text,
  product_name   text,
  category       text,
  unit_price     text,           -- the price charged on this line, in PKR
  quantity       text
);

-- A year of orders, generated with fixed arithmetic instead of random(), so every database that
-- runs this migration gets exactly the same rows and the tests can check exact totals.
-- 360 orders, about one a day; each order has 1 to 3 lines; 12 customers, 14 products.
WITH customers (n, name, email, city) AS (
  VALUES
    (0,  'Karachi Foods',          'orders@karachifoods.example',      'Karachi'),
    (1,  'Lahore Mart',            'orders@lahoremart.example',        'Lahore'),
    (2,  'Islamabad Fresh',        'buying@islamabadfresh.example',    'Islamabad'),
    (3,  'Faisalabad Wholesale',   'orders@fsdwholesale.example',      'Faisalabad'),
    (4,  'Multan Traders',         'purchase@multantraders.example',   'Multan'),
    (5,  'Peshawar Grocers',       'orders@peshawargrocers.example',   'Peshawar'),
    (6,  'Hyderabad Bazaar',       'orders@hyderabadbazaar.example',   'Hyderabad'),
    (7,  'Sialkot Supplies',       'buying@sialkotsupplies.example',   'Sialkot'),
    (8,  'Gujranwala Stores',      'orders@gujranwalastores.example',  'Gujranwala'),
    (9,  'Rawalpindi Retail',      'orders@pindiretail.example',       'Rawalpindi'),
    (10, 'Sukkur Superstore',      'orders@sukkursuperstore.example',  'Sukkur'),
    (11, 'Abbottabad Provisions',  'orders@abbottabadprov.example',    'Abbottabad')
),
products (n, name, category, price) AS (
  VALUES
    (0,  'Basmati Rice 5kg',        'Rice & Grains',      1850.00),
    (1,  'Sella Rice 5kg',          'Rice & Grains',      1650.00),
    (2,  'Chakki Atta 10kg',        'Rice & Grains',      1450.00),
    (3,  'Cooking Oil 1L',          'Cooking Oil',         620.00),
    (4,  'Cooking Oil 5L',          'Cooking Oil',        2950.00),
    (5,  'Desi Ghee 1kg',           'Cooking Oil',        2400.00),
    (6,  'Sugar 1kg',               'Sugar',               165.00),
    (7,  'Green Tea 100 bags',      'Tea & Coffee',        750.00),
    (8,  'Black Tea 950g',          'Tea & Coffee',       1550.00),
    (9,  'Instant Coffee 200g',     'Tea & Coffee',       1350.00),
    (10, 'Red Chilli Powder 400g',  'Spices',              520.00),
    (11, 'Turmeric Powder 400g',    'Spices',              380.00),
    (12, 'Mango Juice 1L',          'Beverages',           290.00),
    (13, 'Mineral Water 6x1.5L',    'Beverages',           540.00)
),
orders AS (
  SELECT i,
         'SO-' || (1000 + i)                       AS order_ref,
         DATE '2026-01-01' + (i - 1) * 365 / 360   AS order_date,
         (i * 7) % 12                              AS customer_n
  FROM generate_series(1, 360) AS i
),
lines AS (
  SELECT o.*, k,
         (o.i * 5 + k * 11) % 14      AS product_n,  -- three different products per order
         1 + (o.i * 3 + k * 7) % 10   AS qty
  FROM orders o
  CROSS JOIN LATERAL generate_series(1, 1 + o.i % 3) AS k
)
INSERT INTO staging.flat_sales
  (org_id, sheet_row, order_ref, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity)
SELECT 'org_demo',
       1 + row_number() OVER (ORDER BY l.i, l.k),
       l.order_ref, l.order_date, c.name, c.email, c.city, p.name, p.category,
       -- Cooking oil went up 8% on 1 July. The line keeps the price actually charged.
       to_char(CASE WHEN p.category = 'Cooking Oil' AND l.order_date >= DATE '2026-07-01'
                    THEN round(p.price * 1.08, 2) ELSE p.price END, 'FM999990.00'),
       l.qty::text
FROM lines l
JOIN customers c ON c.n = l.customer_n
JOIN products  p ON p.n = l.product_n;

-- The mess real spreadsheets have. Each one is a fact typed in more than one place, where
-- one copy was changed and the others weren't.

-- Karachi Foods moved to Hyderabad in October. Whoever kept the sheet typed the new city on
-- new orders only, so the customer now has two cities.
UPDATE staging.flat_sales SET customer_city = 'Hyderabad'
WHERE customer_name = 'Karachi Foods' AND order_date >= DATE '2026-10-01';

-- Lahore Mart changed its ordering email in June; older rows keep the old one.
UPDATE staging.flat_sales SET customer_email = 'purchasing@lahoremart.example'
WHERE customer_name = 'Lahore Mart' AND order_date >= DATE '2026-06-01';

-- Green Tea was filed under "Beverages" on some rows and "Tea & Coffee" on others.
UPDATE staging.flat_sales SET category = 'Beverages'
WHERE product_name = 'Green Tea 100 bags' AND sheet_row % 2 = 0;

-- Several products typed into one cell (breaks first normal form): which quantity and price
-- belong to which product is only known by position in each list.
INSERT INTO staging.flat_sales
  (org_id, sheet_row, order_ref, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity)
VALUES
  ('org_demo', 722, 'SO-1361', DATE '2026-02-11', 'Islamabad Fresh', 'buying@islamabadfresh.example', 'Islamabad',
   'Basmati Rice 5kg, Cooking Oil 1L', 'Rice & Grains, Cooking Oil', '1850.00, 620.00', '4, 6'),
  ('org_demo', 723, 'SO-1362', DATE '2026-04-23', 'Multan Traders', 'purchase@multantraders.example', 'Multan',
   'Sugar 1kg, Black Tea 950g', 'Sugar, Tea & Coffee', '165.00, 1550.00', '20, 3'),
  ('org_demo', 724, 'SO-1363', DATE '2026-06-30', 'Sialkot Supplies', 'buying@sialkotsupplies.example', 'Sialkot',
   'Mango Juice 1L, Mineral Water 6x1.5L, Sugar 1kg', 'Beverages, Beverages, Sugar', '290.00, 540.00, 165.00', '12, 8, 10'),
  ('org_demo', 725, 'SO-1364', DATE '2026-09-17', 'Peshawar Grocers', 'orders@peshawargrocers.example', 'Peshawar',
   'Chakki Atta 10kg, Desi Ghee 1kg', 'Rice & Grains, Cooking Oil', '1450.00, 2592.00', '5, 2'),
  ('org_demo', 726, 'SO-1365', DATE '2026-11-28', 'Rawalpindi Retail', 'orders@pindiretail.example', 'Rawalpindi',
   'Instant Coffee 200g, Green Tea 100 bags', 'Tea & Coffee, Tea & Coffee', '1350.00, 750.00', '3, 4');

-- A customer with a single order, for a single product nobody else buys. Deleting this one row
-- would make the business forget both the customer and the product (the delete anomaly).
INSERT INTO staging.flat_sales
  (org_id, sheet_row, order_ref, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity)
VALUES
  ('org_demo', 727, 'SO-1366', DATE '2026-08-14', 'Quetta Corner Store', 'owner@quettacorner.example', 'Quetta',
   'Saffron 1g', 'Spices', '1200.00', '2');
