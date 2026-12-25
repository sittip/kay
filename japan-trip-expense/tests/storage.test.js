import test from "node:test";
import assert from "node:assert/strict";
import { sumBaht, sumByPeriod } from "../calc.js";
import {
  STORAGE_KEY, addExpense, deleteExpense, loadData, saveTrip, updateExpense,
} from "../storage.js";

function fakeStorage() {
  const items = new Map();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, String(value)),
  };
}

const trip = {
  name: "โตเกียว", startDate: "2027-04-01", endDate: "2027-04-07", defaultRate: 0.21,
};
const ticket = {
  date: "2027-01-10", amount: 15000, currency: "THB",
  category: "ตั๋วเครื่องบิน", paymentMethod: "บัตรเครดิต",
};
const food = {
  date: "2027-04-02", amount: 1000, currency: "JPY",
  category: "อาหาร", paymentMethod: "เงินสด", note: "ราเม็ง",
};

test("เปิดครั้งแรกยังไม่มีข้อมูล", () => {
  assert.deepEqual(loadData(fakeStorage()), { trip: null, expenses: [] });
});

test("บันทึกแล้วอ่านกลับได้ครบ", () => {
  const storage = fakeStorage();
  saveTrip(trip, storage);
  const savedTicket = addExpense(ticket, storage);
  const savedFood = addExpense(food, storage);

  assert.deepEqual(loadData(storage), { trip, expenses: [savedTicket, savedFood] });
  assert.deepEqual(savedTicket, { ...ticket, id: savedTicket.id, rate: null, note: "", owner: "shared" });
  assert.deepEqual(savedFood, { ...food, id: savedFood.id, rate: 0.21, owner: "shared" });
  assert.notEqual(savedTicket.id, savedFood.id);
});

test("ตัวอย่างหลัก: รวม 15,210.00 บาท และคงเดิมเมื่อเปลี่ยนเรตเริ่มต้นเป็น 0.25", () => {
  const storage = fakeStorage();
  saveTrip(trip, storage);
  addExpense(ticket, storage);
  addExpense(food, storage);

  const check = () => {
    const data = loadData(storage);
    assert.equal(sumBaht(data.expenses).toFixed(2), "15210.00");
    assert.deepEqual(sumByPeriod(data.expenses, data.trip), {
      ก่อนเดินทาง: 15000, ระหว่างทริป: 210, หลังทริป: 0,
    });
  };
  check();
  saveTrip({ ...trip, defaultRate: 0.25 }, storage);
  assert.equal(loadData(storage).trip.defaultRate, 0.25);
  check();

  // รายการใหม่หลังเปลี่ยนเรตต้องใช้เรตใหม่
  assert.equal(addExpense(food, storage).rate, 0.25);
});

test("กำหนดเรตเฉพาะรายการได้", () => {
  const storage = fakeStorage();
  saveTrip(trip, storage);
  assert.equal(addExpense({ ...food, rate: 0.22 }, storage).rate, 0.22);
});

test("รายการที่ไม่ถูกต้องจะไม่ถูกบันทึก", () => {
  const storage = fakeStorage();
  assert.throws(() => addExpense(food, storage), RangeError); // JPY แต่ยังไม่มีเรต
  assert.throws(() => addExpense({ ...ticket, amount: 0 }, storage), RangeError);
  assert.deepEqual(loadData(storage).expenses, []);
});

test("ข้อมูลเสียต้องแจ้ง error และไม่ถูกบันทึกทับ", () => {
  for (const broken of ["{เสีย", "null", "{}"]) {
    const storage = fakeStorage();
    storage.setItem(STORAGE_KEY, broken);
    assert.throws(() => loadData(storage), /อ่านข้อมูลที่บันทึกไว้ไม่ได้/);
    assert.throws(() => saveTrip(trip, storage));
    assert.equal(storage.getItem(STORAGE_KEY), broken);
  }
});

test("แก้ไขเฉพาะรายการที่เลือก และใช้เรตของรายการ", () => {
  const storage = fakeStorage();
  saveTrip(trip, storage);
  const first = addExpense(ticket, storage);
  const second = addExpense(food, storage);
  updateExpense(second.id, { ...second, amount: 2000, rate: 0.22 }, storage);
  assert.deepEqual(loadData(storage).expenses, [
    first, { ...second, amount: 2000, rate: 0.22 },
  ]);
  // เปลี่ยนเป็นบาทแล้วต้องไม่มีเรตค้าง
  assert.equal(updateExpense(second.id, { ...second, currency: "THB" }, storage).rate, null);
  // ไม่ส่งเรตมาต้อง error ไม่ใช่ใช้เรตเริ่มต้นแทน
  assert.throws(() => updateExpense(second.id, { ...second, rate: null }, storage), RangeError);
});

test("ลบเฉพาะรายการที่เลือก", () => {
  const storage = fakeStorage();
  saveTrip(trip, storage);
  const first = addExpense(ticket, storage);
  const second = addExpense(food, storage);
  deleteExpense(first.id, storage);
  assert.deepEqual(loadData(storage).expenses, [second]);
  assert.throws(() => deleteExpense(first.id, storage), /ไม่พบรายการนี้/);
  assert.throws(() => updateExpense(first.id, ticket, storage), /ไม่พบรายการนี้/);
});

test("บันทึกและแก้ไขเจ้าของรายการได้", () => {
  const storage = fakeStorage();
  const mine = addExpense({ ...ticket, owner: "me" }, storage);
  assert.equal(loadData(storage).expenses[0].owner, "me");
  updateExpense(mine.id, { ...mine, owner: "other" }, storage);
  assert.equal(loadData(storage).expenses[0].owner, "other");
});
