import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  getPeriod, getTripProgress, groupByDate, isValidAmount, isValidRate, sumBaht, sumByCategory, sumByPeriod,
  sumByPerson,
  toBaht, toLocalDateString,
} from "../calc.js";

const trip = { startDate: "2027-04-01", endDate: "2027-04-07" };
const jpy = (amount, rate, date) => ({ amount, currency: "JPY", rate, date });
const thb = (amount, date) => ({ amount, currency: "THB", rate: null, date });

test("แปลงเยนเป็นบาท และบาทคงเดิม", () => {
  assert.equal(toBaht(jpy(1000, 0.21)), 210);
  assert.equal(toBaht(thb(1234.5)), 1234.5);
  assert.equal(toBaht(thb(1.15)), 1.15);
});

test("ปัดเศษเป็น 2 ตำแหน่ง แบบครึ่งปัดขึ้น", () => {
  assert.equal(toBaht(jpy(1, 0.214)), 0.21);
  assert.equal(toBaht(jpy(1, 0.215)), 0.22);
  // 1.005 คือกรณีที่ Math.round(x * 100) / 100 ให้ผลผิดเป็น 1.00
  assert.equal(toBaht(jpy(5, 0.201)), 1.01);
  assert.equal(toBaht(jpy(1_000_000, 1e-7)), 0.1);
});

test("ปัดแต่ละรายการก่อนรวม", () => {
  // 0.215 x 3 = 0.645 ถ้ารวมก่อนปัดจะได้ 0.65 แต่ปัดก่อนรวมต้องได้ 0.66
  assert.equal(sumBaht([jpy(1, 0.215), jpy(1, 0.215), jpy(1, 0.215)]), 0.66);
});

test("ยอดรวมไม่มีเศษคลาดเคลื่อนจาก float", () => {
  assert.equal(sumBaht([thb(0.1), thb(0.2)]), 0.3);
  assert.equal(sumBaht([]), 0);
});

test("แบ่งช่วง: วันไปและวันกลับนับเป็นระหว่างทริป", () => {
  assert.equal(getPeriod("2027-03-31", trip), "ก่อนเดินทาง");
  assert.equal(getPeriod("2027-04-01", trip), "ระหว่างทริป");
  assert.equal(getPeriod("2027-04-07", trip), "ระหว่างทริป");
  assert.equal(getPeriod("2027-04-08", trip), "หลังทริป");
});

test("ทริปวันเดียวและทริปข้ามปี", () => {
  const oneDay = { startDate: "2027-04-01", endDate: "2027-04-01" };
  assert.equal(getPeriod("2027-04-01", oneDay), "ระหว่างทริป");
  const newYear = { startDate: "2026-12-30", endDate: "2027-01-03" };
  assert.equal(getPeriod("2027-01-01", newYear), "ระหว่างทริป");
  assert.equal(getPeriod("2027-01-04", newYear), "หลังทริป");
});

test("รวมยอดแยกตามช่วง", () => {
  const expenses = [
    thb(100, "2027-03-31"), jpy(100, 0.2, "2027-04-01"),
    jpy(200, 0.2, "2027-04-07"), thb(5.25, "2027-04-08"),
  ];
  assert.deepEqual(sumByPeriod(expenses, trip), {
    ก่อนเดินทาง: 100, ระหว่างทริป: 60, หลังทริป: 5.25,
  });
});

test("ตรวจจำนวนเงินและเรต", () => {
  assert.ok(isValidAmount(1000, "JPY"));
  assert.ok(!isValidAmount(10.5, "JPY"));
  assert.ok(isValidAmount(10.55, "THB"));
  assert.ok(!isValidAmount(10.555, "THB"));
  for (const bad of [0, -1, NaN, Infinity, "10", null]) {
    assert.ok(!isValidAmount(bad, "THB"), `THB ${bad}`);
    assert.ok(!isValidAmount(bad, "JPY"), `JPY ${bad}`);
    assert.ok(!isValidRate(bad), `rate ${bad}`);
  }
  assert.ok(!isValidAmount(10, "USD"));
  assert.throws(() => toBaht(jpy(100, null)), RangeError);
});

test("วันที่ใช้เวลาเครื่อง ไม่เลื่อนตาม UTC", () => {
  // รันใน process แยกเพื่อกำหนดเขตเวลาได้แน่นอน ทั้งฝั่งเร็วและช้ากว่า UTC
  const calcUrl = new URL("../calc.js", import.meta.url).href;
  const code = `
    const { toLocalDateString } = await import(${JSON.stringify(calcUrl)});
    console.log(toLocalDateString(new Date(process.argv[1])));`;
  const dateIn = (TZ, instant) =>
    execFileSync(process.execPath, ["--input-type=module", "-e", code, instant], {
      env: { ...process.env, TZ }, encoding: "utf8",
    }).trim();
  assert.equal(dateIn("Asia/Bangkok", "2027-03-31T17:30:00Z"), "2027-04-01");
  assert.equal(dateIn("Asia/Tokyo", "2027-03-31T15:30:00Z"), "2027-04-01");
  assert.equal(dateIn("America/Los_Angeles", "2027-04-01T02:00:00Z"), "2027-03-31");
  assert.equal(toLocalDateString(new Date(2027, 0, 5, 0, 0)), "2027-01-05");
});

test("รวมยอดตามหมวด เรียงจากมากไปน้อย", () => {
  assert.deepEqual(sumByCategory([
    { ...thb(50), category: "อาหาร" },
    { ...thb(200), category: "ที่พัก" },
    { ...jpy(100, 0.21), category: "อาหาร" },
  ]), [["ที่พัก", 200], ["อาหาร", 71]]);
  assert.deepEqual(sumByCategory([]), []);
});

test("จัดกลุ่มตามวัน ใหม่สุดก่อน", () => {
  const a = thb(1, "2027-04-02");
  const b = thb(2, "2026-12-31");
  const c = thb(3, "2027-04-02");
  assert.deepEqual(groupByDate([a, b, c]), [["2027-04-02", [c, a]], ["2026-12-31", [b]]]);
});

test("ตำแหน่งของวันนี้ในทริป", () => {
  assert.deepEqual(getTripProgress("2027-03-29", trip), {
    period: "ก่อนเดินทาง", daysUntil: 3, day: -2, totalDays: 7, progress: 0,
  });
  assert.deepEqual(getTripProgress("2027-04-01", trip), {
    period: "ระหว่างทริป", daysUntil: 0, day: 1, totalDays: 7, progress: 0,
  });
  assert.equal(getTripProgress("2027-04-04", trip).progress, 0.5);
  assert.equal(getTripProgress("2027-04-07", trip).progress, 1);
  assert.equal(getTripProgress("2027-05-01", trip).period, "หลังทริป");
  const oneDay = { startDate: "2027-04-01", endDate: "2027-04-01" };
  assert.equal(getTripProgress("2027-04-01", oneDay).progress, 0.5);
});

test("ยอดของแต่ละคน: หารกันและของส่วนตัว", () => {
  const ticket = thb(15000);
  const food = jpy(1000, 0.21);
  // ไม่มี owner = รายการเดิม นับเป็นหารกัน
  assert.deepEqual(sumByPerson([ticket, food]), { me: 7605, other: 7605 });
  assert.deepEqual(
    sumByPerson([{ ...ticket, owner: "shared" }, { ...food, owner: "me" }, { ...thb(50.5), owner: "other" }]),
    { me: 7710, other: 7550.5 },
  );
  assert.deepEqual(sumByPerson([]), { me: 0, other: 0 });
});

test("เศษ 1 สตางค์ไม่หาย สองยอดรวมกันเท่ายอดรวม", () => {
  assert.deepEqual(sumByPerson([thb(100.01)]), { me: 50.01, other: 50 });
  // รวมส่วนที่หารกันก่อนแล้วค่อยแบ่ง เศษจึงไม่สะสมทีละรายการ
  assert.deepEqual(sumByPerson([thb(0.01), thb(0.01)]), { me: 0.01, other: 0.01 });
});
