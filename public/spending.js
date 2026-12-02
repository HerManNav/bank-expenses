import { merchantAliases } from './merchant-catalog.js';

const baseRules = [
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

const regionalTerms = {
  'Meal subscriptions': ['subscripció de menjar', 'subscripció de plats preparats', 'subscripció a menús', 'pla setmanal d’àpats'],
  Groceries: ['supermercat', 'hipermercat', 'queviures', 'botiga d’alimentació'],
  'Takeaway & delivery': ['menjar per emportar', 'menjar per endur', 'menjar a domicili', 'plats per emportar'],
  'Dining & cafés': ['restaurant', 'cafè bar', 'menú del dia', 'servei de restauració'],
  'EV charging': ['recàrrega de vehicle', 'recàrrega vehicle elèctric', 'recàrrega elèctrica', 'carregador de vehicle'],
  Fuel: ['benzina', 'benzinera', 'gasoil', 'gasoli', 'carburant', 'estació de servei', 'repostatge'],
  'Parking & tolls': ['aparcament', 'peatge', 'zona blava', 'túnel del cadí'],
  'Vehicle maintenance': ['taller mecànic', 'revisió del vehicle', 'reparació del cotxe', 'canvi de pneumàtics', 'canvi d’oli'],
  'Public transport': ['transport públic', 'bitllet de tren', 'bitllet d’autobús'],
  'Taxi & rideshare': ['ràdio taxi', 'servei de taxi', 'trajecte en taxi', 'servei de vtc'],
  'Streaming & music': ['reproducció en continu', 'música en línia', 'subscripció de música', 'videoclub en línia'],
  'Phone & internet': ['telefonia mòbil', 'telefonia fixa', 'fibra òptica', 'connexió a internet', 'quota d’internet'],
  Pharmacy: ['farmàcies', 'parafarmàcia', 'oficina de farmàcia'],
};

const additionalCategories = [
  {group: 'Housing & bills', category: 'Rent', tags: ['Recurring bill'],
    contains: ['lloguer', 'alquiler', 'arrendament d’habitatge', 'arrendament de l’habitatge', 'arrendament del pis',
      'renda del pis', 'arrendamiento de vivienda']},
  {group: 'Housing & bills', category: 'Electricity & gas', tags: ['Recurring bill'],
    contains: ['factura de la llum', 'consum d’electricitat', 'consum de gas', 'consum energètic', 'subministrament elèctric']},
  {group: 'Housing & bills', category: 'Water', tags: ['Recurring bill'],
    contains: ['factura de l’aigua', 'consum d’aigua', 'rebut de l’aigua']},
  {group: 'Food & drink', category: 'Bakeries',
    contains: ['fleca', 'forn de pa']},
  {group: 'Health', category: 'Opticians',
    contains: ['òptica', 'òptiques']},
  {group: 'Shopping', category: 'Amazon', tags: ['Online shopping'], contains: []},
  {group: 'Shopping', category: 'Clothing & footwear',
    contains: ['botiga de roba', 'roba i calçat', 'sabateria']},
  {group: 'Shopping', category: 'Electronics & appliances',
    contains: ['electrodomèstics', 'botiga d’informàtica']},
  {group: 'Shopping', category: 'Home & DIY',
    contains: ['bricolatge', 'ferreteria', 'decoració de la llar']},
  {group: 'Shopping', category: 'Books & stationery',
    contains: ['llibreria', 'papereria']},
  {group: 'Shopping', category: 'Sports & outdoors',
    contains: ['botiga d’esports', 'material esportiu']},
  {group: 'Shopping', category: 'Beauty & personal care',
    contains: ['perfumeria', 'cosmètica', 'drogueria', 'perruqueria']},
  {group: 'Shopping', category: 'Pet supplies',
    contains: ['botiga de mascotes', 'alimentació animal']},
  {group: 'Shopping', category: 'Toys & games',
    contains: ['botiga de joguines', 'joguines', 'jocs de taula']},
  {group: 'Shopping', category: 'Department stores',
    contains: ['grans magatzems']},
  {group: 'Travel', category: 'Stays & accommodation',
    contains: ['allotjament turístic', 'reserva d’hotel']},
];
const priorityCategories = [
  {group: 'Payment services', category: 'PayPal', contains: ['paypal', 'pay pal']},
  {group: 'Payment services', category: 'Bizum', contains: ['bizum', 'bizums']},
  {group: 'Taxes', category: 'Taxes',
    contains: ['impost', 'impostos', 'impuesto', 'impuestos', 'agència tributària', 'agencia tributaria', 'aeat', 'hisenda',
      'hacienda', 'tributs de catalunya', 'organisme de gestió tributària', 'orgt', 'tribut', 'tributs', 'tributo', 'tributos',
      'ibi', 'i.b.i.', 'irpf', 'ivtm', 'taxa municipal', 'tasa municipal', 'taxa de residus', 'taxa d’escombraries',
      'model 303', 'modelo 303', 'plusvàlua municipal']},
  {group: 'Food & drink', category: 'Bars',
    contains: ['bar', 'bars', 'taverna', 'taberna', 'cerveseria', 'cervecería', 'cocteleria', 'cocktail bar']},
];
const withCatalogue = rule => ({
  ...rule,
  contains: [...new Set([...rule.contains, ...(regionalTerms[rule.category] ?? []), ...merchantAliases(rule.category)])],
});
const subscriptionDefaults = [
  {group: 'Technology', category: 'Software & cloud', tags: ['Subscription'], contains: []},
  {group: 'Entertainment', category: 'Gaming subscriptions', tags: ['Subscription'], contains: []},
  {group: 'Health', category: 'Gym memberships', tags: ['Subscription'],
    contains: ['quota gimnàs', 'quota de gimnàs', 'quota del gimnàs', 'cuota gimnasio', 'cuota de gimnasio', 'cuota del gimnasio']},
].map(withCatalogue);
export const DEFAULT_RULES = [...priorityCategories.map(withCatalogue), ...baseRules.map(withCatalogue),
  ...additionalCategories.map(withCatalogue), ...subscriptionDefaults];
const categories = new Map(DEFAULT_RULES.map(rule => [rule.category, rule]));
export const categoryRule = name => categories.get(name);
export const reviewCategory = 'Needs review';

function normalized(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function transferLabel(party, description) {
  return [party, ...description.split(' | ')].some(label => {
    const text = normalized(label);
    return /^(?:(?:traspaso|transferencia) (?:intern[oa]|entre (?:mis )?cuentas (?:propias|del mismo titular))\b|traspaso(?: (?:emitido|recibido|entre cuentas))?$|traspaso (?:a|desde) (?:mi |tu |la )?cuenta(?:$| (?:naranja|nomina|ahorro|\d+)\b))/.test(text) ||
      /^(?:(?:traspas|transferencia) (?:intern[ao]?|entre comptes (?:propis|del mateix titular))\b|traspas(?: (?:emes|rebut|entre comptes))?$|traspas (?:al|del|a|des de) (?:meu |teu |el |un )?compte(?:$| (?:taronja|nomina|d estalvi|\d+)\b))/.test(text);
  });
}

const transferWords = /(?:^| )(?:traspaso|traspas|transferencia|transfer|bizums?)(?: |$)/;
export const transferCandidate = value => transferWords.test(normalized(value));
const otherRental = /\b(?:lloguer|alquiler) (?:(?:d|de|del|dels|de la|de les|d un|d una|de un|de una) )?(?:cotxes?|coches?|vehicles?|vehiculos?|bicicletes?|bicicletas?|furgonetes?|furgonetas?|motos?|garatges?|garajes?|trasters?|trasteros?|maquinaria|material)\b|\b(?:rent a car|car rental)\b/;
const rentTerms = new Set(['lloguer', 'alquiler']);
const bonpreuServices = /\b(?:esclatoil|esclat oil|bonpreu ?esclat (?:mobilitat|energia))\b/;
const utilityConsumption = /\bconsum (?:(?:d|de|del) )?(?:aigua|energia|energetic|electricitat|electric|llum|gas)\b/;
const amazonGateway = /\b(?:amazon pay|amzn pmts|amzn com pmts|amazon (?:com )?pmt svc)\b/;
const amazonPrime = /\b(?:amazon prime|amz prime|amzn prime|prime video)\b/;
const stationPrefix = /^\s*(?:(?:compra|pago|pagament|tpv|pos)(?:\s+(?:(?:amb|con)\s+)?(?:targeta|tarjeta))?[\s:*-]+)?e\.\s*s\.?(?![\p{L}\p{N}.])/iu;
const wholeWordTerms = new Set([
  'amazon', 'amzn', 'consum', 'mobilitat', 'parlem', 'mango', 'wala', 'drim', 'fgc', 'petrolis', 'spar', 'paypal', 'bizum', 'bizums', 'bar', 'bars',
  'impost', 'impostos', 'impuesto', 'impuestos', 'aeat', 'hisenda', 'hacienda', 'orgt', 'tribut', 'tributs', 'tributo', 'tributos',
  'ibi', 'i b i', 'irpf', 'ivtm',
  ...subscriptionDefaults.flatMap(rule => rule.contains.map(normalized)),
  ...merchantAliases('Streaming & music').map(normalized),
  ...merchantAliases('Bars').map(normalized),
]);
const paymentCategories = new Set(['PayPal', 'Bizum']);
const sorted = (a, b) => b.cents - a.cents || a.name.localeCompare(b.name);
const compileRules = rules => rules.map(rule => ({rule, terms: rule.contains.map(normalized).filter(Boolean)}));
const compiledDefaults = compileRules(DEFAULT_RULES);
const defaultFuel = categoryRule('Fuel');
const defaultGroceries = categoryRule('Groceries');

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

export function summarize(records) {
  let internalTotal = 0;
  let possibleTotal = 0;
  const transactions = records.map(([date, cents, party, description, evidence], index) => {
    const text = normalized(`${party} ${description}`);
    const bordered = ` ${text} `;
    const fuelStation = bordered.includes(' e s ') &&
      [party, ...description.split(' | ')].some(label => stationPrefix.test(label));
    const hasTerm = term => wholeWordTerms.has(term) || rentTerms.has(term)
      ? bordered.includes(` ${term} `) : text.includes(term);
    const matches = ({rule, terms}) => {
      if (fuelStation && rule === defaultFuel) return true;
      if (fuelStation && rule === defaultGroceries) return false;
      if (rule.category === 'Groceries' && bonpreuServices.test(text)) return false;
      if (rule.category === 'Amazon' && amazonGateway.test(text)) return false;
      return terms.some(term => {
        if (rule.category === 'Rent' && rentTerms.has(term) && otherRental.test(text)) return false;
        if (rule.category === 'Groceries' && term === 'consum' && utilityConsumption.test(text)) return false;
        if (rule.category === 'Public transport' && term === 'mobilitat' && /\b(?:taxi|vtc)\b/.test(text)) return false;
        if (rule.category === 'Taxes' && ['hacienda', 'hisenda'].includes(term) && /\b(?:restaurante?|bar|cafeteria|hotel)\b/.test(text)) return false;
        return hasTerm(term);
      });
    };
    const manual = cents < 0 ? categoryRule(evidence?.category) : undefined;
    const rule = manual ?? compiledDefaults.find(matches)?.rule;
    const automatic = Boolean(evidence?.internal || transferLabel(party, description));
    const internal = evidence?.decision ?? automatic;
    const candidate = Boolean(evidence?.transfer || transferWords.test(text));
    const possible = cents < 0 && candidate && !internal && evidence?.decision === undefined;
    const kind = internal ? 'internal' : cents >= 0 ? 'credit' : 'spending';
    const creditCategory = paymentCategories.has(rule?.category) || rule?.category === 'Taxes' ? rule.category : 'Credit or zero';
    const category = {internal: 'Internal transfer', credit: creditCategory}[kind] ??
      (rule?.category ?? reviewCategory);
    const group = kind === 'spending' || (kind === 'credit' && category !== 'Credit or zero')
      ? (rule?.group ?? reviewCategory) : '';
    let tags = kind === 'spending' ? rule?.tags ?? [] : [];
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
  return {transactions, groups, categorizedTotal, needsReview, reviewTotal, total: categorizedTotal + reviewTotal,
    internalTotal, possibleTotal};
}
