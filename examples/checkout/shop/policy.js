export function canOrder(cart) {
  return cart.items.length > 0 && cart.payment === "approved"
}
