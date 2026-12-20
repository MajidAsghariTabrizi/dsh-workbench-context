import { canOrder as permitted } from "../shop/index.js"

export function checkout(cart) {
  return permitted(cart) ? "accepted" : "blocked"
}
