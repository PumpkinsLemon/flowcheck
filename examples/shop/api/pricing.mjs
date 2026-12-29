export function quote(quantity) {
  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 999) return null;
  const subtotal = quantity * 50;
  return subtotal >= 100 ? subtotal - 20 : subtotal;
}
