import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const assetList = /const ASSETS = (\[[^\]]*\])/.exec(read("sw.js"))[1];
const assets = [...assetList.matchAll(/"([^"]+)"/g)].map((match) => match[1]);

test("service worker เก็บไฟล์แอพครบ และทุกไฟล์มีอยู่จริง", () => {
  const appFiles = [
    ...readdirSync(root).filter((name) => /\.(html|css|js)$/.test(name) && name !== "sw.js"),
    ...readdirSync(new URL("icons/", root)).map((name) => `icons/${name}`),
    "manifest.json",
  ];
  assert.deepEqual([...assets].sort(), ["./", ...appFiles].sort());
  for (const path of assets) assert.ok(existsSync(new URL(path, root)), path);
});

test("ไอคอนใน manifest มีอยู่จริง", () => {
  for (const { src } of JSON.parse(read("manifest.json")).icons) {
    assert.ok(existsSync(new URL(src, root)), src);
  }
});
