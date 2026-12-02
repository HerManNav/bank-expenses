export const DEFAULT_RULES = [
  {group: 'Food & drink', category: 'Meal subscriptions', tags: ['Subscription', 'Delivery'],
    contains: ['wetaca', 'hello fresh', 'hellofresh', 'foodinthebox']},
  {group: 'Food & drink', category: 'Groceries',
    contains: ['mercadona', 'lidl', 'aldi', 'carrefour', 'eroski', 'bonpreu', 'consum s.coop', 'hipercor', 'ahorramas']},
  {group: 'Food & drink', category: 'Takeaway & delivery', tags: ['Delivery'],
    contains: ['glovo', 'just eat', 'uber eats', 'deliveroo']},
  {group: 'Food & drink', category: 'Dining & cafés',
    contains: ['restaurante', 'cafetería', 'starbucks', 'burger king', 'mcdonald', 'telepizza']},
  {group: 'Transport', category: 'EV charging', tags: ['Vehicle', 'Electric'],
    contains: ['electromaps', 'ionity', 'tesla supercharger', 'iberdrola recarga', 'zunder']},
  {group: 'Transport', category: 'Fuel', tags: ['Vehicle'],
    contains: ['gasolinera', 'gasolina', 'gasóleo', 'estación de servicio', 'repsol', 'petronor', 'cepsa', 'moeve', 'plenoil', 'ballenoil', 'galp']},
  {group: 'Transport', category: 'Parking & tolls', tags: ['Vehicle'],
    contains: ['aparcamiento', 'parking', 'peaje', 'telpark', 'elparking']},
  {group: 'Transport', category: 'Vehicle maintenance', tags: ['Vehicle'],
    contains: ['norauto', 'feu vert', 'midas', 'taller mecánico', 'itv applus']},
  {group: 'Transport', category: 'Public transport', contains: ['renfe', 'metro de madrid', 'tmb barcelona', 'alsa']},
  {group: 'Transport', category: 'Taxi & rideshare', contains: ['cabify', 'taxi', 'uber trip', 'bolt ride']},
  {group: 'Entertainment', category: 'Streaming & music', tags: ['Subscription'],
    contains: ['spotify', 'netflix', 'disney plus', 'filmin', 'hbo max']},
  {group: 'Housing & bills', category: 'Phone & internet', tags: ['Recurring bill'],
    contains: ['digi spain', 'simyo', 'movistar', 'vodafone', 'másmóvil', 'pepephone']},
  {group: 'Health', category: 'Pharmacy', contains: ['farmacia', 'farmàcia']},
];

const originalDefaults = [
  ['Groceries', 'mercadona|lidl|aldi|carrefour|eroski|bonpreu|consum s.coop'],
  ['Transport', 'renfe|metro de madrid|tmb barcelona|cabify'],
  ['Subscriptions', 'spotify|netflix|disney plus'],
];

const legacyGroups = {Groceries: 'Food & drink', Transport: 'Transport', Subscriptions: 'Entertainment'};
export const ruleGroup = rule => rule.group || (Object.hasOwn(legacyGroups, rule.category) ? legacyGroups[rule.category] : rule.category);

export function reportRules(stored) {
  if (!Array.isArray(stored)) return stored?.rules ?? DEFAULT_RULES;
  const customized = stored.filter(rule =>
    !originalDefaults.some(([name, terms]) => name === rule.category && terms === rule.contains.join('|')));
  return [...customized, ...DEFAULT_RULES].slice(0, 200);
}

function normalized(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function transferLabel(party, description) {
  return [party, ...description.split(' | ')].some(text =>
    /^(?:(?:traspaso|transferencia) (?:intern[oa]|entre (?:mis )?cuentas (?:propias|del mismo titular))\b|traspaso(?: (?:emitido|recibido|entre cuentas))?$|traspaso (?:a|desde) (?:mi |tu |la )?cuenta(?:$| (?:naranja|nomina|ahorro|\d+)\b))/
      .test(normalized(text)));
}

const transferWords = /(?:^| )(?:traspaso|transferencia|transfer|bizum)(?: |$)/;
const sorted = (a, b) => b.cents - a.cents || a.name.localeCompare(b.name);

export function spendingGroups(transactions, tag = '') {
  const grouped = new Map();
  for (const {kind, tags, group, category, cents} of transactions) {
    if (kind !== 'spending' || (tag && !tags.includes(tag))) continue;
    if (!grouped.has(group)) grouped.set(group, {name: group, cents: 0, categories: new Map()});
    const bucket = grouped.get(group);
    bucket.cents -= cents;
    if (!bucket.categories.has(category)) bucket.categories.set(category, {name: category, cents: 0});
    bucket.categories.get(category).cents -= cents;
  }
  return [...grouped.values()].map(group => ({...group, categories: [...group.categories.values()].sort(sorted)})).sort(sorted);
}

export function summarize(records, rules) {
  const compiled = rules.map(rule => ({rule, terms: rule.contains.map(normalized).filter(Boolean)}));
  let internalTotal = 0;
  let possibleTotal = 0;
  const transactions = records.map(([date, cents, party, description, evidence], index) => {
    const text = normalized(`${party} ${description}`);
    const matches = ({terms}) => terms.some(term => text.includes(term));
    let rule = compiled.find(matches)?.rule;
    if (rule?.category === 'Groceries')
      rule = compiled.find(item => item.rule.category === 'Meal subscriptions' && matches(item))?.rule ?? rule;
    const automatic = Boolean(evidence?.ownAccount || evidence?.internal || transferLabel(party, description));
    const internal = evidence?.decision ?? automatic;
    const candidate = Boolean(evidence?.transfer || transferWords.test(text));
    if (evidence?.decision === false && rule?.category === 'Excluded') rule = undefined;
    const possible = cents < 0 && candidate && !internal && evidence?.decision === undefined && rule?.category !== 'Excluded';
    const kind = internal ? 'internal' : cents >= 0 ? 'credit' : rule?.category === 'Excluded' ? 'excluded' : 'spending';
    const category = {internal: 'Internal transfer', credit: 'Credit or zero', excluded: 'Excluded'}[kind] ??
      (rule?.category ?? 'Needs review');
    const group = kind === 'spending' ? (rule ? ruleGroup(rule) : 'Needs review') : '';
    const tags = kind === 'spending' ? rule?.tags ?? [] : [];
    if (cents < 0 && internal) internalTotal -= cents;
    if (possible) possibleTotal -= cents;
    return {date, cents, party, description, index, group, category, tags, kind, possible, decision: evidence?.decision};
  });
  const groups = spendingGroups(transactions);
  const total = groups.reduce((sum, group) => sum + group.cents, 0);
  return {transactions, groups, total, internalTotal, possibleTotal};
}
