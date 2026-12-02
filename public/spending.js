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

const addedInV2 = [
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
const addedInV3 = [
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
export const RULES_VERSION = 3;
export const CUSTOM_RULES_VERSION = 4;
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
const legacyRule = rule => rule.contains.length > 30 ? {...rule, contains: rule.contains.slice(0, 30)} : rule;
const withRegionalTerms = rule => legacyRule(withCatalogue(rule));
const regionalDefaults = addedInV2.map(withRegionalTerms);
export const DEFAULT_RULES = [...addedInV3, ...baseRules.map(withCatalogue), ...addedInV2.map(withCatalogue),
  ...subscriptionDefaults];
const legacyDefaults = DEFAULT_RULES.map(legacyRule);

const originalDefaults = [
  ['Groceries', 'mercadona|lidl|aldi|carrefour|eroski|bonpreu|consum s.coop'],
  ['Transport', 'renfe|metro de madrid|tmb barcelona|cabify'],
  ['Subscriptions', 'spotify|netflix|disney plus'],
];

const legacyGroups = {Groceries: 'Food & drink', Transport: 'Transport', Subscriptions: 'Entertainment'};
export const ruleGroup = rule => rule.group || (Object.hasOwn(legacyGroups, rule.category) ? legacyGroups[rule.category] : rule.category);

export function reportRules(stored) {
  if (!stored) return legacyDefaults;
  if (!Array.isArray(stored)) {
    if (!Array.isArray(stored.rules)) return legacyDefaults;
    if (stored.version === CUSTOM_RULES_VERSION) return [...stored.rules, ...legacyDefaults].slice(0, 200);
    if (stored.version === RULES_VERSION) return stored.rules;
    const updated = stored.rules.map(rule => baseRules.some(base =>
      base.category === rule.category && base.group === ruleGroup(rule) && base.contains.every(term => rule.contains.includes(term)))
      ? withRegionalTerms(rule) : rule);
    for (const rule of stored.version === 2 ? addedInV3 : [...regionalDefaults, ...addedInV3]) {
      if (updated.length < 200 && !updated.some(item => item.category === rule.category)) updated.push(rule);
    }
    return updated;
  }
  const customized = stored.filter(rule =>
    !originalDefaults.some(([name, terms]) => name === rule.category && terms === rule.contains.join('|')));
  return [...customized, ...legacyDefaults].slice(0, 200);
}

// Earlier editors saved the displayed presets alongside any personal rules.
const versionThreeAliases = {
  Groceries: ['valvi', 'jespac'], Fuel: ['petrolis', 'petro7', 'petro 7'], 'Public transport': ['fgc'],
  'Phone & internet': ['orange espagne', 'yoigo'], Opticians: ['alain afflelou'], 'Home & DIY': ['textura interiors'],
  'Beauty & personal care': ['rituals', 'perfumerias primor'],
};
const versionTwoPresets = [...legacyDefaults].map(rule => {
  const newerAliases = versionThreeAliases[rule.category] ?? [];
  const contains = rule.contains.filter(term => !newerAliases.includes(term));
  if (rule.category === 'Groceries') contains.push('supermercats charter', 'charter supermercat');
  return {...rule, contains};
});
const sameTerms = (a, b) => a.length === b.length && b.every(term => a.includes(term));
const baseStreaming = baseRules.find(rule => rule.category === 'Streaming & music');
const previousStreamingPreset = {
  ...baseStreaming, contains: [...baseStreaming.contains, ...regionalTerms[baseStreaming.category]],
};

export function customRules(stored) {
  if (!stored) return [];
  if (stored.version === CUSTOM_RULES_VERSION) return stored.rules;
  const rules = Array.isArray(stored) ? stored : stored.rules ?? [];
  const presets = [...baseRules, ...legacyDefaults, ...versionTwoPresets, previousStreamingPreset];
  return rules.filter(rule => !originalDefaults.some(([name, terms]) =>
    rule.category === name && !rule.group && !rule.tags?.length && rule.contains.join('|') === terms) &&
    !presets.some(preset => rule.category === preset.category && ruleGroup(rule) === preset.group &&
      sameTerms(rule.tags ?? [], preset.tags ?? []) && sameTerms(rule.contains, preset.contains)));
}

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
]);
const paymentCategories = new Set(['PayPal', 'Bizum']);
const sorted = (a, b) => b.cents - a.cents || a.name.localeCompare(b.name);
const compileRules = rules => rules.map(rule => ({rule, terms: rule.contains.map(normalized).filter(Boolean)}));
const compiledDefaults = compileRules(DEFAULT_RULES);
const defaultFuel = DEFAULT_RULES.find(rule => rule.category === 'Fuel');
const defaultGroceries = DEFAULT_RULES.find(rule => rule.category === 'Groceries');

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

export function summarize(records, rules = []) {
  const overrides = rules === DEFAULT_RULES ? [] : compileRules(rules);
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
    let rule = overrides.find(matches)?.rule ?? compiledDefaults.find(matches)?.rule;
    if (rule?.category === 'Groceries')
      rule = compiledDefaults.find(item => item.rule.category === 'Meal subscriptions' && matches(item))?.rule ?? rule;
    if (rule?.category === 'Dining & cafés')
      rule = compiledDefaults.find(item => item.rule.category === 'Bars' && matches(item))?.rule ?? rule;
    const automatic = Boolean(evidence?.ownAccount || evidence?.internal || transferLabel(party, description));
    const internal = evidence?.decision ?? automatic;
    const candidate = Boolean(evidence?.transfer || transferWords.test(text));
    if (evidence?.decision === false && rule?.category === 'Excluded') rule = undefined;
    const possible = cents < 0 && candidate && !internal && evidence?.decision === undefined && rule?.category !== 'Excluded';
    const kind = internal ? 'internal' : cents >= 0 ? 'credit' : rule?.category === 'Excluded' ? 'excluded' : 'spending';
    const creditCategory = paymentCategories.has(rule?.category) || rule?.category === 'Taxes' ? rule.category : 'Credit or zero';
    const category = {internal: 'Internal transfer', credit: creditCategory, excluded: 'Excluded'}[kind] ??
      (rule?.category ?? 'Needs review');
    const group = kind === 'spending' || (kind === 'credit' && category !== 'Credit or zero')
      ? (rule ? ruleGroup(rule) : 'Needs review') : '';
    let tags = kind === 'spending' ? rule?.tags ?? [] : [];
    if (category === 'Amazon' && amazonPrime.test(text) && !tags.includes('Subscription')) tags = [...tags, 'Subscription'];
    if (cents < 0 && internal) internalTotal -= cents;
    if (possible) possibleTotal -= cents;
    return {date, cents, party, description, index, group, category, tags, kind, possible, decision: evidence?.decision};
  });
  const groups = spendingGroups(transactions);
  const total = groups.reduce((sum, group) => sum + group.cents, 0);
  return {transactions, groups, total, internalTotal, possibleTotal};
}
