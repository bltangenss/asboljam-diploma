import {receiptAmount} from './receiptDecimals';

type CatalogRow = Record<string, unknown>;
type Reason = 'lead_time' | 'no_packs' | 'max_packs' | 'invalid_terms';

export type SupplierComparisonRow = {
  supplier_id: string;
  supplier_name: string;
  status: 'eligible' | 'unavailable' | 'unverified';
  reasons: Reason[];
  lead_time_days: number | null;
  min_packs: number | null;
  max_packs: number | null;
  pack_qty: string | null;
  unit_cost_kzt: string | null;
  packs: string | null;
  quantity: string | null;
  surplus_qty: string | null;
  total_cost_kzt: string | null;
  max_qty: string | null;
  shortfall_qty: string | null;
};

const maxScaled = 10n ** 21n; // CSV supports 10^12 units, with nine decimal places.
const isRecord = (value: unknown): value is CatalogRow => typeof value === 'object' && value !== null && !Array.isArray(value);
const validCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000;

export function supplierOfferBillionths(value: unknown): bigint | null {
  if (typeof value !== 'string') return null;
  // Decimal strings stored by the importer may use exponents or insignificant trailing zeros.
  const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) return null;
  const fraction = match[3] || '';
  const digits = (match[2] + fraction).replace(/^0+/, '');
  if (!digits) return 0n;
  if (match[1] === '-') return null;
  const significant = digits.replace(/0+$/, '');
  const exponent = (match[4] || '0').replace(/^([+-]?)0+(?=\d)/, '$1');
  if (significant.length > 22 || exponent.length > 12) return null;
  const power = 9n + BigInt(exponent) + BigInt(digits.length - significant.length - fraction.length);
  if (power < 0n || BigInt(significant.length) + power > 22n) return null;
  const scaled = BigInt(significant) * 10n ** power;
  return scaled <= maxScaled ? scaled : null;
}

type Evaluated = {row: SupplierComparisonRow; cost: bigint; surplus: bigint};

function evaluate(id: string, name: string, terms: CatalogRow | null, unit: unknown, needed: bigint): Evaluated {
  const row: SupplierComparisonRow = {
    supplier_id: id, supplier_name: name, status: 'unverified', reasons: ['invalid_terms'],
    lead_time_days: null, min_packs: null, max_packs: null, pack_qty: null, unit_cost_kzt: null,
    packs: null, quantity: null, surplus_qty: null, total_cost_kzt: null, max_qty: null, shortfall_qty: null,
  };
  const size = supplierOfferBillionths(terms?.pack_qty), price = supplierOfferBillionths(terms?.unit_cost_kzt);
  const min = terms?.min_packs, max = terms?.max_packs, lead = terms?.lead_time_days;
  if (!terms || size === null || size === 0n || price === null ||
      !validCount(min) || !validCount(max) || min > max || !validCount(lead) ||
      ('unit' in terms && terms.unit !== unit)) return {row, cost: 0n, surplus: 0n};

  row.status = 'unavailable';
  row.reasons = lead > 0 ? ['lead_time'] : [];
  row.lead_time_days = lead;
  row.min_packs = min;
  row.max_packs = max;
  row.pack_qty = receiptAmount(size);
  row.unit_cost_kzt = receiptAmount(price);
  const ceiling = (needed + size - 1n) / size;
  // Needed is strictly positive, so the ceiling is at least one even when the MOQ is zero.
  const packs = ceiling < BigInt(min) ? BigInt(min) : ceiling;
  const maximum = BigInt(max) * size;
  row.max_qty = receiptAmount(maximum);
  if (packs > BigInt(max)) {
    row.reasons.push(max === 0 ? 'no_packs' : 'max_packs');
    row.shortfall_qty = receiptAmount(needed - maximum);
    return {row, cost: 0n, surplus: 0n};
  }
  const quantity = packs * size, surplus = quantity - needed, cost = quantity * price;
  row.status = lead === 0 ? 'eligible' : 'unavailable';
  row.packs = String(packs);
  row.quantity = receiptAmount(quantity);
  row.surplus_qty = receiptAmount(surplus);
  row.total_cost_kzt = receiptAmount(cost, 18);
  row.shortfall_qty = '0';
  return {row, cost, surplus};
}

/** Compare one supplier at a time using only its saved quotation for the ingredient. */
export function compareSupplierOffers(ingredient: CatalogRow, requested: string,
                                      suppliers: readonly CatalogRow[]): SupplierComparisonRow[] | null {
  const origin = ingredient.data_origin, unit = ingredient.unit, id = ingredient.ingredient_id;
  if ((origin !== 'SYNTHETIC' && origin !== 'REAL') || (unit !== 'kg' && unit !== 'L') || typeof id !== 'string' || !id) return null;
  const input = requested.trim();
  if (!/^\d+(?:[.,]\d{1,9})?$/.test(input)) return null;
  const needed = supplierOfferBillionths(input.replace(',', '.'));
  if (needed === null || needed === 0n) return null;
  const seen = new Set<string>(), results: Evaluated[] = [];
  for (const supplier of suppliers) {
    const sourceId = supplier.supplier_id, name = supplier.supplier_name;
    if (typeof sourceId !== 'string' || !sourceId || seen.has(sourceId) || typeof name !== 'string' || !name.trim() ||
        supplier.data_origin !== origin || !Array.isArray(supplier.offers)) return null;
    seen.add(sourceId);
    const matches: CatalogRow[] = [];
    for (const offer of supplier.offers) {
      if (!isRecord(offer) || offer.data_origin !== origin || offer.supplier_id !== sourceId ||
          typeof offer.ingredient_id !== 'string' || !offer.ingredient_id) return null;
      if (offer.ingredient_id === id) matches.push(offer);
    }
    if (matches.length) results.push(evaluate(sourceId, name, matches.length === 1 ? matches[0] : null, unit, needed));
  }
  results.sort((left, right) => {
    const eligibleLeft = left.row.status === 'eligible', eligibleRight = right.row.status === 'eligible';
    if (eligibleLeft !== eligibleRight) return eligibleLeft ? -1 : 1;
    if (eligibleLeft) {
      if (left.cost !== right.cost) return left.cost < right.cost ? -1 : 1;
      if (left.surplus !== right.surplus) return left.surplus < right.surplus ? -1 : 1;
    }
    return left.row.supplier_id < right.row.supplier_id ? -1 : left.row.supplier_id > right.row.supplier_id ? 1 : 0;
  });
  return results.map(item => item.row);
}
