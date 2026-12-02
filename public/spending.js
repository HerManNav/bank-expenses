import { DEFAULT_RULES, categoryRule, gymMembershipTerms, wholeWordTerms } from './categories.js';
import { merchantAliases } from './merchant-catalog.js';
import { findMerchantCategory } from './merchant-directory.js';
import { normalized, transferLabel, transferWords, unconfirmedTraspaso } from './transaction-text.js';

export { DEFAULT_RULES } from './categories.js';

export const reviewCategory = 'Needs review';

const otherRental = /\b(?:lloguer|alquiler) (?:(?:d|de|del|dels|de la|de les|d un|d una|de un|de una) )?(?:cotxes?|coches?|vehicles?|vehiculos?|bicicletes?|bicicletas?|furgonetes?|furgonetas?|motos?|garatges?|garajes?|trasters?|trasteros?|maquinaria|material)\b|\b(?:rent a car|car rental)\b/;
const rentTerms = new Set(['lloguer', 'alquiler']);
const bonpreuServices = /\b(?:esclatoil|esclat oil|bonpreu ?esclat (?:mobilitat|energia))\b/;
const utilityConsumption = /\bconsum (?:(?:d|de|del) )?(?:aigua|energia|energetic|electricitat|electric|llum|gas)\b/;
const amazonGateway = /\b(?:amazon pay|amzn pmts|amzn com pmts|amazon (?:com )?pmt svc)\b/;
const amazonPrime = /\b(?:amazon prime|amz prime|amzn prime|prime video)\b/;
// Some statements join the station name directly to the abbreviation.
const stationAbbreviation = /(?<![\p{L}\p{N}.])e\.\s*s(?:\.(?![\p{L}\p{N}](?:\.|$))|(?![\p{L}\p{N}.]))/iu;
const stationWords = /\b(?:estacion|estacio|estac|est) ?(?:(?:de|del) ?)?(?:serv(?:icios?|eis?)?|srv)(?= |$)/;
const genericFood = /\b(?:food|foods|comida|alimentacio|alimentacion|queviures)\b/;
const charterTravel = /\b(?:vuelo|voli?|flight|boat|yacht|jet|aereo|bus) charter\b|\bcharter (?:vuelo|voli?|flight|boat|yacht|jet|aereo|bus)\b/;
const insurerNameOnly = /^(?:(?:recibo|rebut|cargo) (?:de )?)?(?:zurich|reale|pelayo|ocaso|sanitas|santa ?lucia|mgs|amv|imq)(?: (?:es|\d{3,}))*$/;
const merchantPatterns = new Map([
  ['Groceries', /\b(?:super(?:mercats?|mercados?)? ?charter|bon ?area|corporacio alimentaria (?:de )?guissona)\b/],
  ['Bars & cafés', /\b(?:horchaterias?|orxateries?|horchatas?|orxates?|orxata|(?:frankfurt )?bon ?profit ?gava|casa ?nancy|la ?rambleta)\b/],
  ['General merchandise', /\bba[sz]ar ?oriental\b/],
  ['Clothing & footwear', /\b(?:rapid ?regidor|zee ?man)\b/],
  ['Sports & outdoors', /\bguara ?(?:mascun|deportes)\b/],
  ['Cinema', /\bmooby(?: ?cinem(?:a|as|es))?\b/],
  ['Wallapop', /\bwalla ?pop\b/],
  ['Insurance', /\b(?:(?:recibo|rebut|prima|poliza|polissa|cuota|quota|renovacion|renovacio) (?:(?:de|del|d) )?(?:(?:la|l) )?(?:seguros?|asseguranc(?:a|es))|(?:seguros?|asseguranc(?:a|es)) (?:(?:de|del|d) )?(?:(?:la|l) )?(?:auto|automovil|cotxe|coche|moto|hogar|llar|salud|salut|vida|decesos|viatge|viaje|accidents?|accidentes|mascotes|mascotas|dental|caucion|caucio|lloguer|impago|impagament|multirriesgo|multirisc))\b/],
]);
const paymentCategories = new Set(['PayPal', 'Bizum']);
const sorted = (a, b) => b.cents - a.cents || a.name.localeCompare(b.name);
const compileRules = rules => rules.map(rule => ({rule, terms: rule.contains.map(normalized).filter(Boolean)}));
const compiledDefaults = compileRules(DEFAULT_RULES);
const namedVenues = ['Stays & accommodation', 'Takeaway & delivery']
  .map(category => ({rule: categoryRule(category), terms: merchantAliases(category).map(normalized)}));
const gasRule = categoryRule('Gas');
const otherFoodRule = categoryRule('Other food & drink');
const pensionMovement = /\b(?:aportacion (?:a |al )?plan de pensiones|aportacio (?:a |al )?pla de pensions|rescate (?:de |del )?plan de pensiones|rescat (?:de |del )?pla de pensions)\b/;

export function spendingGroups(transactions, tag = '') {
  const grouped = new Map();
  for (const {kind, tags, group, category, cents} of transactions) {
    if (kind !== 'spending' || category === reviewCategory || (tag && !tags.includes(tag))) continue;
    if (!grouped.has(group)) grouped.set(group, {name: group, cents: 0, categories: new Map()});
    const bucket = grouped.get(group);
    bucket.cents -= cents;
    if (!bucket.categories.has(category)) bucket.categories.set(category, {name: category, cents: 0});
    bucket.categories.get(category).cents -= cents;
  }
  return [...grouped.values()].map(group => ({...group, categories: [...group.categories.values()].sort(sorted)})).sort(sorted);
}

export function spendingSegments(report, {group, category, tag, excluded = []} = {}) {
  const groups = tag ? spendingGroups(report.transactions, tag) : report.groups;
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

export function summarize(records) {
  let internalTotal = 0;
  let possibleTotal = 0;
  const transactions = records.map(([date, cents, party, description, evidence], index) => {
    const label = `${party} ${description}`;
    const text = normalized(label);
    const bordered = ` ${text} `;
    const fuelStation = stationAbbreviation.test(label) || stationWords.test(text);
    const standaloneInsurer = insurerNameOnly.test(text) || (party && description &&
      [party, ...description.split(' | ')].some(part => insurerNameOnly.test(normalized(part))));
    const hasTerm = term => wholeWordTerms.has(term) || rentTerms.has(term)
      ? bordered.includes(` ${term} `) : text.includes(term);
    const matches = ({rule, terms}) => {
      if (fuelStation && !paymentCategories.has(rule.category) && rule.category !== 'Taxes') return rule === gasRule;
      if (rule.category === 'Groceries' && bonpreuServices.test(text)) return false;
      if (rule.category === 'Amazon' && amazonGateway.test(text)) return false;
      if (rule.category === 'Groceries' && charterTravel.test(text) && /\bcharter\b/.test(text)) return false;
      if (rule.category === 'Insurance' && standaloneInsurer) return true;
      if (merchantPatterns.get(rule.category)?.test(text)) return true;
      return terms.some(term => {
        if (rule.category === 'Rent' && rentTerms.has(term) && otherRental.test(text)) return false;
        if (rule.category === 'Groceries' && term === 'consum' && utilityConsumption.test(text)) return false;
        if (rule.category === 'Public transport' && term === 'mobilitat' && /\b(?:taxi|vtc)\b/.test(text)) return false;
        if (rule.category === 'Taxes' && ['hacienda', 'hisenda'].includes(term) && /\b(?:restaurante?|bar|cafeteria|hotel)\b/.test(text)) return false;
        return hasTerm(term);
      });
    };
    const explicitInternal = transferLabel(party, description);
    const ambiguousTraspaso = !explicitInternal && unconfirmedTraspaso(party, description);
    const automatic = explicitInternal || Boolean(evidence?.internal && !ambiguousTraspaso);
    const internal = evidence?.decision ?? automatic;
    const manual = cents < 0 ? categoryRule(evidence?.category) : undefined;
    const candidate = Boolean(evidence?.transfer || transferWords.test(text));
    const unresolved = cents < 0 && !internal && !manual && evidence?.decision === undefined && candidate;
    const inferred = manual ?? (pensionMovement.test(text) ? categoryRule('Pensions') : compiledDefaults.find(matches)?.rule);
    const namedVenue = !manual && inferred?.category === 'Bars & cafés' ? namedVenues.find(matches)?.rule : undefined;
    const knownTransfer = !ambiguousTraspaso && (paymentCategories.has(inferred?.category) || inferred?.group === 'Investments');
    const possible = unresolved && !knownTransfer;
    const rule = possible ? undefined : namedVenue ?? inferred ?? (cents < 0 && !internal ?
      categoryRule(findMerchantCategory(party, description)) ?? (genericFood.test(text) ? otherFoodRule : undefined) : undefined);
    const kind = internal ? 'internal' : cents !== 0 && rule?.group === 'Investments' ? 'investment' : cents >= 0 ? 'credit' : 'spending';
    const creditCategory = paymentCategories.has(rule?.category) || rule?.category === 'Taxes' ? rule.category : 'Credit or zero';
    const category = {internal: 'Internal transfer', credit: creditCategory}[kind] ??
      (rule?.category ?? reviewCategory);
    const group = kind === 'spending' || kind === 'investment' || (kind === 'credit' && category !== 'Credit or zero')
      ? (rule?.group ?? reviewCategory) : '';
    let tags = kind === 'spending' ? rule?.tags ?? [] : [];
    if (category === 'Gyms & fitness' && gymMembershipTerms.some(hasTerm)) tags = [...tags, 'Subscription'];
    if (category === 'Amazon' && amazonPrime.test(text) && !tags.includes('Subscription')) tags = [...tags, 'Subscription'];
    if (cents < 0 && internal) internalTotal -= cents;
    if (possible) possibleTotal -= cents;
    return {date, cents, party, description, index, group, category, tags, kind, possible,
      manualCategory: manual?.category, decision: evidence?.decision};
  });
  const groups = spendingGroups(transactions);
  const needsReview = transactions.filter(row => row.kind === 'spending' && row.category === reviewCategory);
  const reviewTotal = needsReview.reduce((sum, row) => sum - row.cents, 0);
  const categorizedTotal = groups.reduce((sum, group) => sum + group.cents, 0);
  const investments = transactions.filter(row => row.kind === 'investment');
  const invested = investments.reduce((sum, row) => sum - Math.min(0, row.cents), 0);
  const returned = investments.reduce((sum, row) => sum + Math.max(0, row.cents), 0);
  return {transactions, groups, categorizedTotal, needsReview, reviewTotal, total: categorizedTotal + reviewTotal,
    internalTotal, possibleTotal, investments, invested, returned};
}
