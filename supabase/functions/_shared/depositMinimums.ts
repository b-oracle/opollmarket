export const MIN_DEPOSIT_NGN = 2000;
export const MIN_DEPOSIT_USD = 2;

export function meetsDepositMinimum(amount: number, currency: string): boolean {
  return Number.isFinite(amount) && amount >= (currency === "NGN" ? MIN_DEPOSIT_NGN : MIN_DEPOSIT_USD);
}