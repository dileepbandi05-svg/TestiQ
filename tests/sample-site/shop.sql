-- Sample data for the database tests. Runs in PostgreSQL and in MySQL.
CREATE TABLE orders (id integer PRIMARY KEY, customer varchar(40) NOT NULL, state varchar(20) NOT NULL, amount decimal(10, 2) NOT NULL, note varchar(40));
INSERT INTO orders VALUES (1, 'Asha', 'paid', 12.50, NULL), (2, 'Bala', 'paid', 7.00, 'gift'), (3, 'Chitra', 'open', 99.90, NULL);
CREATE TABLE numbers (n integer PRIMARY KEY);
INSERT INTO numbers WITH RECURSIVE r (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 990) SELECT n FROM r;
INSERT INTO numbers SELECT n + 990 FROM numbers;
