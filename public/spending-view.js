export const reviewCategory = 'Needs review';

export function emptyReport() {
  return {transactions: [], groups: [], categorizedTotal: 0, needsReview: [], reviewTotal: 0, total: 0,
    internalTotal: 0, possibleTotal: 0, investments: [], invested: 0, returned: 0};
}

export function spendingSegments({groups}, {group, category, excluded = []} = {}) {
  const omitted = new Set(excluded);
  if (group) {
    const categories = groups.find(item => item.name === group)?.categories ?? [];
    return categories.filter(item => !category || item.name === category).map(({name, cents}) =>
      omitted.has(name) ? {name, cents: 0, excludedCents: cents} : {name, cents, excludedCents: 0});
  }
  return groups.map(({name, cents, categories}) => {
    const excludedCents = categories.reduce((total, item) => total + (omitted.has(item.name) ? item.cents : 0), 0);
    return {name, cents: cents - excludedCents, excludedCents};
  });
}
