import { DEFAULT_RULES, categoryRule, gymMembershipTerms } from './categories.js';
import { findMerchantCategory } from './merchant-directory.js';
import { normalized, transferLabel, transferWords, unconfirmedTraspaso } from './transaction-text.js';

export { DEFAULT_RULES } from './categories.js';

export const reviewCategory = 'Needs review';

const otherRental = /\b(?:lloguer|alquiler) (?:(?:d|de|del|dels|de la|de les|d un|d una|de un|de una) )?(?:cotxes?|coches?|vehicles?|vehiculos?|bicicletes?|bicicletas?|furgonetes?|furgonetas?|motos?|garatges?|garajes?|trasters?|trasteros?|maquinaria|material)\b|\b(?:rent a car|car rental)\b/;
const rentTerms = new Set(['lloguer', 'alquiler']);
const bonpreuServices = /\b(?:esclatoil|esclat oil|bonpreu ?esclat (?:mobilitat|energia))\b/;
const utilityConsumption = /\bconsumo? (?:(?:d|de|del) )?(?:aigua|agua|energia|energetic|energetico|electricitat|electricidad|electric|llum|luz|gas)\b/;
const heatingFuel = /\b(?:gasoil|gasoli|gasoleo) (?:de |per a |para )?calefaccion?\b/;
const amazonGateway = /\b(?:amazon pay|amzn pmts|amzn com pmts|amazon (?:com )?pmt svc)\b/;
const amazonPrime = /\b(?:amazon prime|amz prime|amzn prime|prime video)\b/;
const hospitalityContext = /\b(?:restaurants?|restaurantes?|bar|cafes?|cafeterias?|cafeteries|(?:ch|x)urreri(?:as?|es)|pizzerias?|taverna|taberna|hotel)\b/;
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
const compiledDefaults = DEFAULT_RULES.map(rule => ({rule, terms: [...new Set(rule.contains.map(normalized))]}));
const authorities = compiledDefaults.filter(({rule}) => paymentCategories.has(rule.category) || rule.group === 'Taxes');
const descriptions = compiledDefaults.filter(entry => !authorities.includes(entry));
const charging = descriptions.find(({rule}) => rule.category === 'EV charging');
const aliasIndex = Map.groupBy(DEFAULT_RULES.flatMap(rule => rule.aliases.map(alias => {
  const term = normalized(alias);
  return {rule, term, words: term.split(' ').length};
})), ({term}) => term.split(' ')[0]);
const branchNumber = /^(\p{L}{3,})\d{2,8}$/u;
const otherFoodRule = categoryRule('Other food & drink');
const pensionMovement = /\b(?:aportacion (?:a |al )?plan de pensiones|aportacio (?:a |al )?pla de pensions|rescate (?:de |del )?plan de pensiones|rescat (?:de |del )?pla de pensions)\b/;

function findAlias(fields, eligible) {
  let merchant;
  for (const [fieldIndex, field] of fields.entries()) {
    const tokens = field.split(' ');
    let best = 0;
    let winner;
    for (let index = 0; index < tokens.length; index++) {
      const first = tokens[index];
      const branch = branchNumber.exec(first)?.[1];
      for (const key of branch ? [first, branch] : [first]) {
        for (const {rule, term, words} of aliasIndex.get(key) ?? []) {
          if (words < best) continue;
          const label = words === 1 ? key : [key, ...tokens.slice(index + 1, index + words)].join(' ');
          if (label !== term || !eligible(rule, term)) continue;
          winner = words === best && winner !== rule ? null : rule;
          best = words;
        }
      }
    }
    if (!best) continue;
    if (fieldIndex === 0) return winner;
    if (!winner || (merchant && merchant !== winner)) return null;
    merchant = winner;
  }
  return merchant;
}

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
    const fields = [party, ...description.split(' | ')].map(normalized);
    const text = fields.filter(Boolean).join(' ');
    const bordered = ` ${fields.join(' | ')} `;
    const fuelStation = stationAbbreviation.test(label) || stationWords.test(text);
    const standaloneInsurer = fields.some(part => insurerNameOnly.test(part));
    const hasTerm = term => bordered.includes(` ${term} `);
    const eligible = (rule, term) => {
      if (rule.category === 'Groceries') {
        if (bonpreuServices.test(text) || (term === 'charter' && charterTravel.test(text))) return false;
        if (term === 'consum' && utilityConsumption.test(text)) return false;
      }
      if (rule.category === 'Amazon' && amazonGateway.test(text)) return false;
      if (rule.category === 'Gas' && heatingFuel.test(text)) return false;
      if (rule.category === 'Public transport' && term === 'mobilitat' && /\b(?:taxi|vtc)\b/.test(text)) return false;
      return true;
    };
    const matches = ({rule, terms}) => {
      if (rule.category === 'Insurance' && standaloneInsurer) return true;
      if (rule.category === 'Electricity & gas' && heatingFuel.test(text)) return true;
      if (eligible(rule) && merchantPatterns.get(rule.category)?.test(text)) return true;
      return terms.some(term => {
        if (!eligible(rule, term)) return false;
        if (rule.category === 'Rent' && rentTerms.has(term) && otherRental.test(text)) return false;
        if (rule.category === 'Taxes' && ['hacienda', 'hisenda'].includes(term) && hospitalityContext.test(text))
          return false;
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
    let inferred = manual;
    if (!inferred && !internal) {
      inferred = authorities.find(matches)?.rule ?? (fuelStation ? categoryRule('Gas') : undefined) ??
        (pensionMovement.test(text) ? categoryRule('Pensions') : undefined) ??
        (matches(charging) ? charging.rule : undefined) ?? findAlias(fields, eligible);
      if (inferred === undefined) inferred = descriptions.find(matches)?.rule;
    }
    const knownTransfer = !ambiguousTraspaso && (paymentCategories.has(inferred?.category) || inferred?.group === 'Investments');
    const possible = unresolved && !knownTransfer;
    const rule = possible || inferred === null ? undefined : inferred ?? (cents < 0 && !internal ?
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
