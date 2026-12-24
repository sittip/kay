-- Default categories and payment methods. Idempotent: runs after every migration.
INSERT INTO jtrip.expense_categories (code, name, icon, sort_order) VALUES
  ('AIRFARE', 'Airfare', 'plane', 1),
  ('ACCOMMODATION', 'Accommodation', 'bed', 2),
  ('TRANSPORTATION', 'Transportation', 'train', 3),
  ('FOOD', 'Food & Beverage', 'utensils', 4),
  ('SHOPPING', 'Shopping', 'shopping-bag', 5),
  ('ATTRACTIONS', 'Attractions & Activities', 'ticket', 6),
  ('INSURANCE', 'Travel Insurance', 'shield', 7),
  ('INTERNET', 'Internet / SIM / eSIM', 'wifi', 8),
  ('LUGGAGE', 'Luggage & Baggage', 'luggage', 9),
  ('CAR_RENTAL', 'Car Rental', 'car', 10),
  ('FUEL_TOLL', 'Fuel & Toll', 'fuel', 11),
  ('OTHER', 'Other Expenses', 'tag', 12),
  ('EMERGENCY', 'Emergency Fund', 'siren', 13)
ON CONFLICT (code) WHERE code IS NOT NULL DO UPDATE SET name = excluded.name, icon = excluded.icon, sort_order = excluded.sort_order;

INSERT INTO jtrip.payment_methods (type, name, sort_order) VALUES
  ('CASH', 'Cash', 1), ('CREDIT_CARD', 'Credit card', 2), ('DEBIT_CARD', 'Debit card', 3), ('IC_CARD', 'IC card (Suica / PASMO)', 4),
  ('QR_PAYMENT', 'QR payment', 5), ('BANK_TRANSFER', 'Bank transfer', 6), ('OTHER', 'Other', 7)
ON CONFLICT (type) WHERE trip_id IS NULL DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order;
