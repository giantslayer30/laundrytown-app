-- Laundry Town — database schema (Cloudflare D1 / SQLite)
-- Money is stored in paise (integer). ₹12.50 = 1250.
-- Times are stored as ISO strings in UTC.

PRAGMA foreign_keys = ON;

-- ───────────── People who use the app ─────────────
CREATE TABLE IF NOT EXISTS staff (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('owner','staff','device')),
  pin_hash    TEXT,                       -- salted SHA-256 of 4–6 digit PIN
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  staff_id    INTEGER NOT NULL REFERENCES staff(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  expires_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  ip          TEXT NOT NULL,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts(ip, at);

-- ───────────── Price list ─────────────
CREATE TABLE IF NOT EXISTS services (           -- DRY CLEAN, STEAM IRON, …
  id      INTEGER PRIMARY KEY,
  code    TEXT NOT NULL UNIQUE,                 -- DC, SI, HC, BC, LL, SC, R, HB, PG
  name    TEXT NOT NULL,
  board_lane TEXT NOT NULL DEFAULT 'wash',      -- which lane on the work board
  sort    INTEGER NOT NULL DEFAULT 0,
  active  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS categories (         -- Womens wear, Mens Wear, …
  id          INTEGER PRIMARY KEY,
  service_id  INTEGER NOT NULL REFERENCES services(id),
  name        TEXT NOT NULL,
  sort        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS items (
  id           INTEGER PRIMARY KEY,
  category_id  INTEGER NOT NULL REFERENCES categories(id),
  name         TEXT NOT NULL,                   -- Saree
  variant      TEXT NOT NULL DEFAULT '',        -- Silk / Designer / '' for none
  price_paise  INTEGER NOT NULL,
  unit         TEXT NOT NULL DEFAULT 'pc' CHECK (unit IN ('pc','kg','sqft','set')),
  sort         INTEGER NOT NULL DEFAULT 0,
  active       INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_items_cat ON items(category_id);

-- ───────────── Customers ─────────────
CREATE TABLE IF NOT EXISTS businesses (          -- Hotel Roopa, Velora PG, …
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  billing_day  INTEGER NOT NULL DEFAULT 15,      -- invoice day of month
  notes        TEXT NOT NULL DEFAULT '',
  active       INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS customers (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  phone        TEXT,                             -- normalised 10-digit where possible
  alt_phone    TEXT,
  address      TEXT NOT NULL DEFAULT '',
  notes        TEXT NOT NULL DEFAULT '',         -- e.g. "Sanitize wash", "watch shop uncle"
  business_id  INTEGER REFERENCES businesses(id),
  source       TEXT NOT NULL DEFAULT 'store',
  needs_review TEXT NOT NULL DEFAULT '',         -- why this row should be checked
  fabklean_id  TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name COLLATE NOCASE);

-- ───────────── Racks (where finished orders wait) ─────────────
CREATE TABLE IF NOT EXISTS racks (
  id      INTEGER PRIMARY KEY,
  code    TEXT NOT NULL UNIQUE,      -- what's printed on the rack label: A1, B3, FLOOR
  name    TEXT NOT NULL DEFAULT '',  -- plain description: "Left wall, top shelf"
  sort    INTEGER NOT NULL DEFAULT 0,
  active  INTEGER NOT NULL DEFAULT 1
);

-- ───────────── Care instructions (switchable, e.g. MTO only once there's a hydro extractor) ─────────────
CREATE TABLE IF NOT EXISTS care_options (
  code        TEXT PRIMARY KEY,
  label       TEXT NOT NULL,
  hint        TEXT NOT NULL DEFAULT '',
  price_paise INTEGER NOT NULL DEFAULT 0,   -- 0 = free
  kind        TEXT NOT NULL DEFAULT 'care' CHECK (kind IN ('care','addon')),  -- care = instruction (free), addon = upcharge
  per         TEXT NOT NULL DEFAULT 'item' CHECK (per IN ('item','kg','order')),
  qty_mode    TEXT NOT NULL DEFAULT 'manual' CHECK (qty_mode IN ('manual','pcs','kg')),  -- default multiplier
  services    TEXT NOT NULL DEFAULT '',     -- limit to service codes, e.g. 'SC' for shoe stitch; '' = all
  active      INTEGER NOT NULL DEFAULT 1,
  sort        INTEGER NOT NULL DEFAULT 0
);

-- Customer standing instructions ("always sanitize", "hard starch on shirts")
CREATE TABLE IF NOT EXISTS customer_prefs (
  id           INTEGER PRIMARY KEY,
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  care         TEXT NOT NULL,              -- care_options.code
  applies_to   TEXT NOT NULL DEFAULT '',   -- '' = whole order; else item name match, e.g. "Shirt"
  note         TEXT NOT NULL DEFAULT ''
);

-- Customer typing their own details on the shop iPad
CREATE TABLE IF NOT EXISTS self_checkins (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  phone       TEXT NOT NULL,
  address     TEXT NOT NULL DEFAULT '',
  customer_id INTEGER REFERENCES customers(id),
  status      TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','used','dismissed')),
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- ───────────── Orders ─────────────
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS orders (
  id             INTEGER PRIMARY KEY,
  code           TEXT NOT NULL UNIQUE,           -- LT-461
  customer_id    INTEGER REFERENCES customers(id),
  customer_name  TEXT NOT NULL,                  -- snapshot (legacy orders may not link)
  business_id    INTEGER REFERENCES businesses(id),
  status         TEXT NOT NULL DEFAULT 'received'
                 CHECK (status IN ('pickup','received','in_process','ready','delivered','cancelled')),
  channel        TEXT NOT NULL DEFAULT 'walk_in'
                 CHECK (channel IN ('walk_in','pickup','delivery','pickup_delivery')),
  express        INTEGER NOT NULL DEFAULT 0,
  urgent         INTEGER NOT NULL DEFAULT 0,
  silk           INTEGER NOT NULL DEFAULT 0,     -- delicate handling
  chem           INTEGER NOT NULL DEFAULT 0,     -- dipped in chemical
  chem_at        TEXT,
  chem_note      TEXT NOT NULL DEFAULT '',
  tags           TEXT NOT NULL DEFAULT '',       -- comma list: heavy, fabric, …
  notes          TEXT NOT NULL DEFAULT '',
  placed_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  due_at         TEXT,
  ready_at       TEXT,
  delivered_at   TEXT,
  pcs            INTEGER NOT NULL DEFAULT 0,
  bags           INTEGER NOT NULL DEFAULT 0,
  hangers        INTEGER NOT NULL DEFAULT 0,
  subtotal_paise INTEGER NOT NULL DEFAULT 0,
  discount_paise INTEGER NOT NULL DEFAULT 0,
  discount_label TEXT NOT NULL DEFAULT '',
  total_paise    INTEGER NOT NULL DEFAULT 0,
  paid_paise     INTEGER NOT NULL DEFAULT 0,
  created_by     INTEGER REFERENCES staff(id),
  assigned_to    INTEGER REFERENCES staff(id),
  public_token   TEXT UNIQUE,                    -- for the customer status link
  legacy         INTEGER NOT NULL DEFAULT 0,     -- imported from Fabklean
  invoice_id     INTEGER,                        -- business monthly invoice
  rack_id        INTEGER REFERENCES racks(id),   -- where the finished order is kept
  parent_id      INTEGER REFERENCES orders(id),  -- add-on work split off an order (darning, dyeing)
  self_checkin_id INTEGER                        -- customer typed their own details on the iPad
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, due_at);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_business ON orders(business_id, placed_at);
CREATE INDEX IF NOT EXISTS idx_orders_placed ON orders(placed_at);

CREATE TABLE IF NOT EXISTS order_items (
  id           INTEGER PRIMARY KEY,
  order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_id      INTEGER REFERENCES items(id),
  service_code TEXT NOT NULL,                    -- snapshot, so price-list edits don't change old orders
  label        TEXT NOT NULL,                    -- "Saree · Silk"
  qty          REAL NOT NULL DEFAULT 1,          -- pieces, or kg for per-kg items
  pcs          INTEGER NOT NULL DEFAULT 1,       -- physical pieces counted
  unit         TEXT NOT NULL DEFAULT 'pc',
  unit_paise   INTEGER NOT NULL,
  amount_paise INTEGER NOT NULL,
  note         TEXT NOT NULL DEFAULT '',
  care         TEXT NOT NULL DEFAULT '',          -- comma list of care codes: hand_wash, bleed_risk, hard_starch, sanitize, mto
  state        TEXT NOT NULL DEFAULT 'with_us' CHECK (state IN ('with_us','held','delivered')),
  held_reason  TEXT NOT NULL DEFAULT '',
  colour       TEXT NOT NULL DEFAULT '',          -- per-piece notes, as at the counter today
  damage       TEXT NOT NULL DEFAULT '',          -- e.g. "tear near collar" — protects the shop
  stains       TEXT NOT NULL DEFAULT '',          -- e.g. "tear — customer deciding on darning"
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

CREATE TABLE IF NOT EXISTS payments (
  id          INTEGER PRIMARY KEY,
  order_id    INTEGER REFERENCES orders(id),
  invoice_id  INTEGER,
  customer_id INTEGER REFERENCES customers(id),
  amount_paise INTEGER NOT NULL,
  mode        TEXT NOT NULL CHECK (mode IN ('gpay','vyapaar','cash','card','phonepe','paytm','other')),
  ref         TEXT NOT NULL DEFAULT '',
  tendered_paise INTEGER,                    -- cash handed over (e.g. ₹500 note)
  change_paise   INTEGER NOT NULL DEFAULT 0, -- change given back
  extra_paise    INTEGER NOT NULL DEFAULT 0, -- "keep the change": paid over the bill
  taken_by    INTEGER REFERENCES staff(id),
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_at ON payments(at);

CREATE TABLE IF NOT EXISTS order_photos (
  id         INTEGER PRIMARY KEY,
  order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  r2_key     TEXT NOT NULL,
  caption    TEXT NOT NULL DEFAULT '',
  taken_by   INTEGER REFERENCES staff(id),
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Upcharges applied to an order (per item line, per kg, or per order)
CREATE TABLE IF NOT EXISTS order_addons (
  id            INTEGER PRIMARY KEY,
  order_id      INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_item_id INTEGER REFERENCES order_items(id) ON DELETE CASCADE,  -- NULL = whole order
  code          TEXT NOT NULL,
  label         TEXT NOT NULL,
  qty           REAL NOT NULL DEFAULT 1,
  qty_mode      TEXT NOT NULL DEFAULT 'manual' CHECK (qty_mode IN ('manual','pcs','kg')),  -- × typed, × pieces, × kg
  unit_paise    INTEGER NOT NULL,
  amount_paise  INTEGER NOT NULL
);

-- Every change to an order, so you can see who did what ("Logs" in Fabklean)
CREATE TABLE IF NOT EXISTS order_events (
  id        INTEGER PRIMARY KEY,
  order_id  INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  type      TEXT NOT NULL,                       -- created, status, payment, edit, flag, photo, message
  detail    TEXT NOT NULL DEFAULT '',
  staff_id  INTEGER REFERENCES staff(id),
  at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_events_order ON order_events(order_id);

-- ───────────── Pickups & deliveries ─────────────
CREATE TABLE IF NOT EXISTS trips (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('pickup','delivery')),
  customer_id  INTEGER REFERENCES customers(id),
  order_id     INTEGER REFERENCES orders(id),
  address      TEXT NOT NULL DEFAULT '',
  scheduled_at TEXT NOT NULL,
  assigned_to  INTEGER REFERENCES staff(id),
  status       TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','done','missed','cancelled')),
  notes        TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_trips_when ON trips(status, scheduled_at);

-- Special per-piece rates for a business (overrides the normal price list)
CREATE TABLE IF NOT EXISTS business_prices (
  business_id  INTEGER NOT NULL REFERENCES businesses(id),
  item_id      INTEGER NOT NULL REFERENCES items(id),
  price_paise  INTEGER NOT NULL,
  PRIMARY KEY (business_id, item_id)
);

-- Item packages for quick batch entry ("Room set": bedsheet + 2 pillow covers + 2 bath towels)
CREATE TABLE IF NOT EXISTS packages (
  id           INTEGER PRIMARY KEY,
  business_id  INTEGER REFERENCES businesses(id),   -- NULL = available to everyone
  name         TEXT NOT NULL,
  sort         INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS package_items (
  package_id  INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  item_id     INTEGER NOT NULL REFERENCES items(id),
  qty         INTEGER NOT NULL DEFAULT 1
);

-- Shop details printed on invoices (bank, UPI, GSTIN, address). Typed in by owners in Settings.
CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- ───────────── Business monthly invoices ─────────────
CREATE TABLE IF NOT EXISTS invoices (
  id            INTEGER PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,            -- INV-B-2026-12-ROOPA
  business_id   INTEGER NOT NULL REFERENCES businesses(id),
  period_start  TEXT NOT NULL,
  period_end    TEXT NOT NULL,
  total_paise   INTEGER NOT NULL DEFAULT 0,
  paid_paise    INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','void')),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
