import test from "node:test";
import assert from "node:assert/strict";
import { formatBaht, formatDate, formatYen } from "../format.js";

test("รูปแบบเงิน", () => {
  assert.equal(formatBaht(1234.5), "฿1,234.50");
  assert.equal(formatBaht(15210), "฿15,210.00");
  assert.equal(formatBaht(0), "฿0.00");
  assert.equal(formatYen(1234), "¥1,234");
});

test("วันที่ภาษาไทย ไม่เลื่อนวัน", () => {
  assert.match(formatDate("2027-04-02"), /2 เม\.ย\. 2027/);
});
