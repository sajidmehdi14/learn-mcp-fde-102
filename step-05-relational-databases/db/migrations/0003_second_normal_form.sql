-- 0003: second normal form (2NF).
--
-- The rule: in a table whose key has several columns, every other column depends on the
-- *whole* key, not on part of it.
--
-- What breaks it in staging.sales_1nf, whose key is (org_id, order_ref, product_name):
--   - order_date, customer_name, customer_email and customer_city depend only on
--     (org_id, order_ref): they are facts about the order, repeated on each of its lines;
--   - category depends only on (org_id, product_name): it is a fact about the product,
--     repeated on every line that sells it.
--   - quantity and unit_price do depend on the whole key: how many of *this* product on
--     *this* order, at the price charged on *this* line. They stay.
--
-- The fix: move each fact to the table whose whole key it depends on.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_ref      text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_ref)
);

CREATE TABLE staging.products_2nf (
  org_id       text NOT NULL,
  product_name text NOT NULL,
  category     text NOT NULL,
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_lines_2nf (
  org_id       text          NOT NULL,
  order_ref    text          NOT NULL,
  product_name text          NOT NULL,
  quantity     integer       NOT NULL CHECK (quantity > 0),
  unit_price   numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_ref, product_name),
  -- The foreign keys include org_id, so a line can only point at its own company's order and product.
  FOREIGN KEY (org_id, order_ref)    REFERENCES staging.orders_2nf (org_id, order_ref),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

-- One row per order. If an order's lines disagreed about its date or customer, DISTINCT would
-- return two rows for it, the primary key would refuse the second, and the migration would stop.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_ref, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- One row per product. Here the data *does* disagree: Green Tea was filed under both "Tea &
-- Coffee" and "Beverages". A table with one category per product can't hold both, so normalizing
-- forces a decision a person has to make. Ours: Green Tea is "Tea & Coffee", like the other teas.
-- Any other product with two categories would still make the primary key refuse the insert.
INSERT INTO staging.products_2nf
SELECT DISTINCT org_id, product_name,
       CASE WHEN product_name = 'Green Tea 100 bags' THEN 'Tea & Coffee' ELSE category END
FROM staging.sales_1nf;

INSERT INTO staging.order_lines_2nf
SELECT org_id, order_ref, product_name, quantity, unit_price
FROM staging.sales_1nf;
