const WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const CHECK = "10X98765432";

export function idCheckChar(body17: string): string {
  if (!/^\d{17}$/.test(body17)) return "";
  let sum = 0;
  for (let index = 0; index < 17; index += 1) {
    sum += Number(body17[index]) * WEIGHTS[index];
  }
  return CHECK[sum % 11];
}

export function isValidIdCard(value: string): boolean {
  if (!/^[1-9]\d{16}[\dXx]$/.test(value)) return false;
  const year = Number(value.slice(6, 10));
  const month = Number(value.slice(10, 12));
  const day = Number(value.slice(12, 14));
  if (year < 1900 || year > 2100) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return false;
  }
  return idCheckChar(value.slice(0, 17)) === value[17].toUpperCase();
}
