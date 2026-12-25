# Laundry Town app — requirements log

## 15 Dec 2026 (Anvita + Rahul)
1. **Change calculator** — cash tendered (₹100/200/500/2000 or typed) → "Give back ₹X" in big type. "Keep the change" records the extra as a separate amount (e.g. bill ₹716, paid ₹750 → ₹34 extra), never mixed into the bill.
2. **Customer self check-in on the iPad** — customer types name/phone/address while staff count clothes. Kiosk screen shows nothing about other customers; staff PIN to leave it. The entry pops up on the counter to attach to the order.
3. **Care per item, not per order** — silk/delicates are wet-washable unless colour bleeds; only heavy handwork/zari/delicate net is hand wash. Options: Wet wash OK, Colour bleed risk, Hand wash only, Hard starch, Sanitize wash, MTO dip (off until a hydro extractor arrives). Board shows them as care symbols.
4. **Racks** — finished orders get a rack code (A1, B3…) and bag count at "Mark ready". Search/board shows "Rack B2 · 3 bags". Racks are free-named (shop racks are uneven); printable rack labels.
5. **Bag tags** — one tag per bag: "LT-461 · 1/3", customer name, rack.
6. **Partial delivery** — hold back specific items (e.g. tear → darning?). Rest delivered and settled; held items stay open. Add-on work (darning, dyeing) becomes a linked order billed separately (LT-461 → LT-461-A).
7. **Customer standing instructions** — e.g. Sarvesh: always sanitize wash; another customer: hard starch on shirts. Auto-applied to new orders, removable per order.
8. **Business batch orders** — per-piece only (no per kg), special bulk rates per business (business_prices override the normal list). Packages (e.g. bedsheet set) add several items at once; counts editable.
9. **Batch invoice** — for a period (Roopa: monthly, paid on the 15th): itemised by item, NOT by date — item, total count, rate, amount; grand total; previous dues/payments; Laundry Town letterhead; bank details + UPI QR from Settings. Downloadable PDF / printable.
10. Work is shared with a partner laundry shop but billed in Laundry Town's name (open question: track the split?).
11. **Upcharges (add-ons)** — imported from Fabklean (15): starch ₹10/pc, saree starch ₹20, hard starch ₹50, hanger packaging ₹10, sanitise ₹30/pc or ₹20/kg, expert stain ₹49, heavy stain ₹89, soiled heavy stain ₹120, deodoriser ₹49, fragrance ₹20/order, leather polish ₹99 pair/₹149 bag, trim detailing ₹49, shoe stitch ₹75. Per item, per kg or per order; customer prefs auto-add them.
12. **Per-piece notes at intake** — colour, damage (protects the shop), stains — as in Fabklean's item-notes screen.
13. **Sanitise wash = ₹60 for everyone** (one price; old ₹30/pc and ₹20/kg rates switched off). Every add-on has a **multiplier** (× 1, × 2, × 3 or typed) for bigger loads; qty stored on order_addons.qty.
14. **Add-on multiplier mode is selectable**: Manual (× typed), Per piece (× the item's pieces), Per kg (× weight). Each add-on has a default; staff can switch per order.
15. **"Credit" = card payment** → payment mode `card` (Fabklean's 22 "Credit" payments imported as card).
16. **Printers**: TSC **TE244** (taffeta roll → bag/garment tags; TSPL-EZD; USB) and Posiflow **PSF KP 206** (thermal receipts, ESC/POS; paper width 58/80mm to confirm). Plan: a small **print bridge** on the shop computer the printers are plugged into — it pulls print jobs from the app over the internet (outbound only) and sends them to the USB printers, so the iPad, phones and laptop can all print.
17. **Hotel Roopa billing**: calendar month (1st–30th/31st), paid on the 15th of next month. Owner-only info.
18. **Roles — money is owner-only.** Staff never see revenue, month-wise totals, business billing/invoices, reports or settings (Fabklean shows these to everyone — fix). Staff see only: the bill of the order in front of them and their own collections today (for cash-up).
19. **Receipt layout is adjustable (owner setting)** — 58 mm roll (384 dots wide). Each block has its own size: shop header, order code, items, **total**, **amount due**, **due date**, footer (S / M / L / XL), plus show/hide per block. Receipts are rendered as an image (not printer fonts) so ₹, bold, big numbers and Kannada all print correctly. Live preview while adjusting. Complaint: Fabklean prints the amounts too small (calculations are fine; keep the same rounding).

## 25 Dec 2026 (Anvita)
20. **No double entry** — nobody types an order in both Fabklean and the app. Owners load Fabklean's pending-orders CSV on the Orders screen (Load Fabklean sheet); loading it again refreshes dates and amounts and keeps the stage and sorting set here.
21. **Sorting** — wash and fold / wash and iron orders are sorted into whites/lights and darks. Dry clean items are washed separately or hand washed; staff decide.
