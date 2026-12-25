import test from "node:test";
import assert from "node:assert/strict";
import { formatBaht, formatDate, formatDateRange, formatYen } from "../format.js";

test("รูปแบบเงิน", () => {
  assert.equal(formatBaht(1234.5), "฿1,234.50");
  assert.equal(formatBaht(15210), "฿15,210.00");
  assert.equal(formatBaht(0), "฿0.00");
  assert.equal(formatYen(1234), "¥1,234");
});

test("วันที่ภาษาไทย ไม่เลื่อนวัน", () => {
  assert.match(formatDate("2027-04-02"), /2 เม\.ย\. 2027/);
  assert.equal(formatDateRange("2026-12-30", "2027-01-03"), "30 ธ.ค. 2026 – 3 ม.ค. 2027");
});
