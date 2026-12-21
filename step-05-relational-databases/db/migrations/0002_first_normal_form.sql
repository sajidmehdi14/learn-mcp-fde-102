-- 0002: first normal form (1NF).
--
-- The rule: every cell holds one value, every column has one type, and each row can be told
-- apart by a key.
--
-- What breaks it in staging.flat_sales:
--   - product_name, category, unit_price and quantity sometimes hold lists ("Sugar 1kg, Black Tea
--     950g" with quantity "20, 3"), so one row is really several order lines;
--   - unit_price and quantity are text, so nothing stops "abc" or "-5";
--   - there is no key: nothing says which row is which.
--
-- The fix: one row per product per order, with real types, and a key. An order never lists the
-- same product twice, so (org_id, order_ref, product_name) identifies a line. The company is part
-- of the key from the start, so two companies can use the same order numbers.

CREATE TABLE staging.sales_1nf (
  org_id         text          NOT NULL,
  order_ref      text          NOT NULL,
  product_name   text          NOT NULL,
  order_date     date          NOT NULL,
  customer_name  text          NOT NULL,
  customer_email text          NOT NULL,
  customer_city  text          NOT NULL,
  category       text          NOT NULL,
  unit_price     numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  quantity       integer       NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_ref, product_name)
);

-- Split every list into separate lines. unnest() with several arrays walks them side by side, so
-- the first product gets the first category, price and quantity, and so on. If one list were
-- shorter, unnest() would fill the gap with NULL, the NOT NULL columns would refuse it, and the
-- whole migration would roll back instead of guessing.
INSERT INTO staging.sales_1nf
  (org_id, order_ref, product_name, order_date, customer_name, customer_email, customer_city,
   category, unit_price, quantity)
SELECT f.org_id, f.order_ref, trim(line.product), f.order_date,
       f.customer_name, f.customer_email, f.customer_city,
       trim(line.category), trim(line.price)::numeric(12,2), trim(line.qty)::integer
FROM staging.flat_sales AS f,
     unnest(string_to_array(f.product_name, ','),
            string_to_array(f.category, ','),
            string_to_array(f.unit_price, ','),
            string_to_array(f.quantity, ',')) AS line (product, category, price, qty);
