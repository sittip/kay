import test from "node:test";
import assert from "node:assert/strict";
import { createBackup, parseBackup } from "../backup.js";
import { loadData, replaceData } from "../storage.js";

const data = {
  trip: { name: "โตเกียว", startDate: "2027-04-01", endDate: "2027-04-07", defaultRate: 0.21 },
  expenses: [
    {
      id: "a", date: "2027-01-10", amount: 15000, currency: "THB", rate: null,
      category: "ตั๋วเครื่องบิน", paymentMethod: "บัตรเครดิต", note: "", owner: "shared",
    },
    {
      id: "b", date: "2027-04-02", amount: 1000, currency: "JPY", rate: 0.21,
      category: "อาหาร", paymentMethod: "เงินสด", note: "ราเม็ง \"ชินจูกุ\"", owner: "me",
    },
  ],
};

test("สำรองแล้วกู้คืนได้เหมือนเดิมทุกอย่าง", () => {
  const items = new Map([["japan-trip-expense", "{เสีย"]]);
  const storage = { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, v) };
  assert.deepEqual(parseBackup(createBackup(data)), data);
  // กู้คืนทับข้อมูลที่เสียได้
  replaceData(parseBackup(createBackup(data)), storage);
  assert.deepEqual(loadData(storage), data);
});

test("รายการเก่าที่ไม่มีเจ้าของนับเป็นหารกัน", () => {
  const { owner, ...old } = data.expenses[0];
  assert.equal(parseBackup(createBackup({ ...data, expenses: [old] })).expenses[0].owner, "shared");
});

test("ไฟล์ผิดหรือเสียต้องไม่ผ่าน", () => {
  const good = JSON.parse(createBackup(data));
  for (const text of ["", "สวัสดี", "null", "[]", "{}", createBackup(data).slice(0, -20)]) {
    assert.throws(() => parseBackup(text), undefined, text);
  }
  const wrongFile = [
    { app: "อื่น" }, { version: 2 }, { trip: null }, { expenses: null }, { expenses: [null] },
    { trip: { ...good.trip, endDate: "2027-03-01" } },
    { trip: { ...good.trip, name: " " } },
    { trip: { ...good.trip, defaultRate: 0 } },
    { expenses: [good.expenses[0], good.expenses[0]] },
  ];
  for (const change of wrongFile) {
    assert.throws(() => parseBackup(JSON.stringify({ ...good, ...change })), undefined, JSON.stringify(change));
  }
  const wrongExpense = [
    { id: "" }, { date: "2/4/2027" }, { amount: "1000" }, { amount: 0 }, { amount: 1.5 },
    { currency: "USD" }, { rate: null }, { rate: -1 }, { rate: 1e25 }, { category: "x" }, { paymentMethod: "x" },
    { owner: "x" }, { note: 5 },
  ];
  for (const change of wrongExpense) {
    const expenses = [good.expenses[0], { ...good.expenses[1], ...change }];
    assert.throws(() => parseBackup(JSON.stringify({ ...good, expenses })), undefined, JSON.stringify(change));
  }
});
