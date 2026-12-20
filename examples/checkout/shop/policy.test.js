import test from "node:test"
import assert from "node:assert/strict"
import { canOrder } from "./policy.js"

test("canOrder requires an item and an approved payment", () => {
  assert.equal(canOrder({ items: ["book"], payment: "approved" }), true)
  assert.equal(canOrder({ items: ["book"], payment: "pending" }), false)
  assert.equal(canOrder({ items: [], payment: "approved" }), false)
})