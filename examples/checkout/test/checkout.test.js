import test from "node:test"
import assert from "node:assert/strict"
import { checkout } from "../app/checkout.js"

test("accepts a paid cart with an item", () => {
  assert.equal(checkout({ items: ["book"], payment: "approved" }), "accepted")
})

test("blocks a cart that has not been paid for", () => {
  assert.equal(checkout({ items: ["book"], payment: "pending" }), "blocked")
})

test("blocks an empty cart even after payment approval", () => {
  assert.equal(checkout({ items: [], payment: "approved" }), "blocked")
})
