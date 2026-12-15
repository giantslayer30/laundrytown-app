"""Builds db/seed.sql from the Fabklean exports in data/.

Run:  python3 scripts/build_seed.py
Nothing is deleted: odd rows are imported with a `needs_review` note.
"""
import csv, re, secrets, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "db" / "seed.sql"

def q(v):
    if v is None:
        return "NULL"
    if isinstance(v, (int, float)):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"

def paise(x):
    return int(round(float(x) * 100))

sql = ["PRAGMA foreign_keys = OFF;", "BEGIN TRANSACTION;" if False else ""]

# ── Staff (PINs are set on first login, not here) ──
staff = [(1, "Anvita", "owner"), (2, "Rahul", "owner"), (3, "Abdulla", "staff"),
         (4, "Mohan Pillai", "staff"), (5, "Shop iPad", "device")]
for i, n, r in staff:
    sql.append(f"INSERT INTO staff (id,name,role) VALUES ({i},{q(n)},{q(r)});")

# ── Services, categories, items ──
SERVICES = [  # fabklean name, code, display name, lane
    ("DRY CLEAN", "DC", "Dry Clean", "dryclean"),
    ("STEAM IRON", "SI", "Steam Iron", "iron"),
    ("LT LITE", "LL", "LT Lite (Wash)", "wash"),
    ("HOME CARE", "HC", "Home Care", "wash"),
    ("SHOE CARE", "SC", "Shoe Care", "care"),
    ("BAG CARE", "BC", "Bag Care", "care"),
    ("RESTORATION", "R", "Restoration", "restoration"),
    ("Hotel B2B", "HB", "Hotel B2B", "wash"),
    ("PG washing", "PG", "PG Washing", "wash"),
]
svc_id, cat_id = {}, {}
for n, (fk, code, name, lane) in enumerate(SERVICES, 1):
    svc_id[fk.lower()] = n
    sql.append(f"INSERT INTO services (id,code,name,board_lane,sort) VALUES ({n},{q(code)},{q(name)},{q(lane)},{n});")

def unit_for(item, variant):
    s = (item + " " + variant).lower()
    if "per kg" in s or item.lower() in ("wash & fold", "wash & iron"):
        return "kg"
    if "sqft" in s:
        return "sqft"
    return "pc"

items = 0
with open(DATA / "price_list.csv") as f:
    for row in csv.DictReader(f):
        s = svc_id[row["service"].strip().lower()]
        key = (s, row["category"])
        if key not in cat_id:
            cat_id[key] = len(cat_id) + 1
            sql.append(f"INSERT INTO categories (id,service_id,name,sort) VALUES ({cat_id[key]},{s},{q(row['category'])},{cat_id[key]});")
        items += 1
        sql.append(
            f"INSERT INTO items (id,category_id,name,variant,price_paise,unit,sort) VALUES "
            f"({items},{cat_id[key]},{q(row['item'].strip())},{q(row['variant'].strip())},{paise(row['price_inr'])},{q(unit_for(row['item'], row['variant']))},{items});")

# ── Businesses ──
BUSINESSES = [(1, "Hotel Roopa"), (2, "Velora PG"), (3, "SSK"), (4, "Hotel Surabhi")]
for i, n in BUSINESSES:
    sql.append(f"INSERT INTO businesses (id,name,billing_day) VALUES ({i},{q(n)},15);")
BUSINESS_PHONES = {"6284997634": 1, "7829726729": 2}

# ── Customers ──
def norm_phone(p):
    d = re.sub(r"\D", "", p or "")
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    return d

customers, review = [], []
by_name = {}
with open(DATA / "customers_raw.csv") as f:
    rows = list(csv.reader(f))[2:]
for r in rows:
    if len(r) < 6 or not r[0].strip():
        continue
    fid, name, phone, tags, source, _ = [c.strip() for c in r[:6]]
    p = norm_phone(phone)
    flags = []
    if name.lower() in ("test", "dummy") or p in ("0000000000", "1111111111", "00000"):
        flags.append("looks like a test entry")
    elif len(p) == 11 and p.startswith("0"):
        flags.append("landline number")
    elif len(p) != 10:
        flags.append(f"phone has {len(p)} digits")
    customers.append(dict(fid=fid, name=name, phone=p, notes=tags, source=(source or "staff").lower(),
                          review="; ".join(flags), business=BUSINESS_PHONES.get(p)))
# duplicate names → review (not merged)
from collections import Counter
nc = Counter(c["name"].lower() for c in customers)
for c in customers:
    if nc[c["name"].lower()] > 1:
        c["review"] = "; ".join(filter(None, [c["review"], "same name as another customer"]))
for i, c in enumerate(customers, 1):
    c["id"] = i
    by_name.setdefault(c["name"].lower(), []).append(i)
    sql.append(
        f"INSERT INTO customers (id,name,phone,notes,business_id,source,needs_review,fabklean_id) VALUES "
        f"({i},{q(c['name'])},{q(c['phone'] or None)},{q(c['notes'])},{q(c['business'])},{q(c['source'])},{q(c['review'])},{q(c['fid'])});")

# ── Legacy orders (totals only; Fabklean's export has no item lines) ──
MODE = {"googlepay": "gpay", "google": "gpay", "cash": "cash", "credit": "card",
        "phonepay": "phonepe", "paytm": "paytm"}
with open(DATA / "orders_raw.csv") as f:
    rows = list(csv.DictReader(list(f)[1:]))
orders = 0
max_code = 0
for r in rows:
    code = (r.get("Order Id") or "").strip()
    if not code.startswith("LT-"):
        continue
    orders += 1
    m = re.match(r"LT-(\d+)", code)
    max_code = max(max_code, int(m.group(1)))
    name = r["Customer Name"].strip()
    ids = by_name.get(name.lower(), [])
    cust = ids[0] if len(ids) == 1 else None
    biz = 1 if "Hotel Roopa" in (r["Bussiness A/C"] or "") else None
    status_pay = r["Status"].strip()
    total = paise(r["Amount"])
    paid = total if status_pay == "Paid" else 0
    placed = r["Date of Booking"] + "T06:30:00Z"
    delivered = (r["Invoice Date"] + "T12:00:00Z") if r["Invoice Date"] else None
    notes = r["Notes"].strip().strip('"')
    if status_pay == "Partially Paid":
        notes = (notes + " · " if notes else "") + "Fabklean: partially paid (amount unknown)"
    sql.append(
        "INSERT INTO orders (id,code,customer_id,customer_name,business_id,status,notes,placed_at,delivered_at,pcs,"
        "subtotal_paise,discount_paise,discount_label,total_paise,paid_paise,legacy,public_token) VALUES "
        f"({orders},{q(code)},{q(cust)},{q(name)},{q(biz)},'delivered',{q(notes)},{q(placed)},{q(delivered)},"
        f"{int(float(r['Pcs'] or 0))},{paise(r['Sub Total'])},{paise(r['Discount'] or 0)},{q(r['Discount Type'] or '')},"
        f"{total},{paid},1,{q(secrets.token_urlsafe(9))});")
    if paid:
        modes = [m for m in (x.strip().replace(" ", "").lower() for x in (r["Payment Mode"] or "").split(",")) if m]
        mode = MODE.get(modes[0], "other") if modes else "other"
        sql.append(
            f"INSERT INTO payments (order_id,customer_id,amount_paise,mode,ref,at) VALUES "
            f"({orders},{q(cust)},{paid},{q(mode)},{q('Fabklean: ' + (r['Payment Mode'] or '').strip(', '))},{q(delivered or placed)});")

sql.append(f"INSERT INTO counters (name,value) VALUES ('order_code',{max(max_code, 460)});")
sql.append("PRAGMA foreign_keys = ON;")
OUT.write_text("\n".join(s for s in sql if s) + "\n")

flagged = [c for c in customers if c["review"]]
print(f"items={items} customers={len(customers)} flagged={len(flagged)} legacy_orders={orders} next_code=LT-{max(max_code,460)+1}")
for c in flagged:
    print(f"  review: {c['name']} ({c['phone']}): {c['review']}")

# ── Care instructions (free) and add-ons (upcharges, from Fabklean) ──
CARE = [  # code, label, hint, price_inr, kind, per, services, active
  ("wet_wash_ok", "Wet wash OK", "Silk/delicate, no colour bleed", 0, "care", "item", "", 1),
  ("bleed_risk", "Colour bleed risk", "Wash alone or dry clean", 0, "care", "item", "", 1),
  ("hand_wash", "Hand wash only", "Heavy handwork, zari, delicate net", 0, "care", "item", "", 1),
  ("mto", "MTO dip", "Switch on once the hydro extractor arrives", 0, "care", "item", "", 0),
  ("starch", "Starch", "Formal shirts, cotton kurtas", 10, "addon", "item", "", 1),
  ("starch_saree", "Starch (saree)", "", 20, "addon", "item", "", 1),
  ("hard_starch", "Hard starch", "Extra / heavy linen starch", 50, "addon", "item", "", 1),
  ("hanger_pack", "Hanger packaging", "Any pressed garment", 10, "addon", "item", "", 1),
  ("sanitize", "Sanitise wash", "Per load; use × for bigger loads", 60, "addon", "order", "", 1),
  ("sanitize_kg", "Sanitise wash (per kg)", "Old Fabklean rate — off", 20, "addon", "kg", "", 0),
  ("stain_expert", "Expert stain treatment", "Per garment", 49, "addon", "item", "", 1),
  ("stain_heavy", "Heavy stain treatment", "", 89, "addon", "item", "", 1),
  ("stain_soiled", "Soiled cloth heavy stain", "", 120, "addon", "item", "", 1),
  ("deodorizer", "Anti-microbial deodoriser", "Per item", 49, "addon", "item", "", 1),
  ("fragrance", "Premium fragrance boost", "Per order", 20, "addon", "order", "", 1),
  ("leather_pair", "Leather polish & condition (pair)", "", 99, "addon", "item", "SC", 1),
  ("leather_bag", "Leather polish & condition (bag)", "", 149, "addon", "item", "BC", 1),
  ("trim_detail", "Trim cleaning & detailing", "", 49, "addon", "item", "", 1),
  ("shoe_stitch", "Shoe stitch work", "", 75, "addon", "item", "SC", 1),
]
with open(OUT, "a") as f:
    for i, (code, label, hint, rs, kind, per, svcs, active) in enumerate(CARE, 1):
        qm = {"item": "pcs", "kg": "kg", "order": "manual"}[per]   # default multiplier; staff can switch per order
        f.write("INSERT INTO care_options (code,label,hint,price_paise,kind,per,qty_mode,services,active,sort) VALUES (%s);\n"
                % ",".join(q(v) for v in (code, label, hint, rs * 100, kind, per, qm, svcs, active, i)))
    f.write("INSERT INTO customer_prefs (customer_id,care,note) SELECT id,'sanitize','From Fabklean tag' FROM customers WHERE notes LIKE '%anitize%';\n")
print(f"care/addons={len(CARE)}")
