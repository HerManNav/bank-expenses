export const DEFAULT_RULES = [
  {category: 'Groceries', contains: ['mercadona', 'lidl', 'aldi', 'carrefour', 'eroski', 'bonpreu', 'consum s.coop']},
  {category: 'Transport', contains: ['renfe', 'metro de madrid', 'tmb barcelona', 'cabify']},
  {category: 'Subscriptions', contains: ['spotify', 'netflix', 'disney plus']},
];

export function summarize(records, rules) {
  const compiled = rules.map(({category, contains}) => [category, contains.map(term => term.toLowerCase())]);
  const totals = new Map();
  const transactions = records.map(([date, cents, party, description]) => {
    let category = 'Credit or zero';
    if (cents < 0) {
      const text = `${party} ${description}`.toLowerCase();
      category = compiled.find(([, terms]) => terms.some(term => text.includes(term)))?.[0] ?? 'Needs review';
      if (category !== 'Excluded') totals.set(category, (totals.get(category) ?? 0) - cents);
    }
    return [date, party, description, category, cents];
  });
  return {transactions, totals: [...totals].sort(([nameA, a], [nameB, b]) => b - a || nameA.localeCompare(nameB))};
}
