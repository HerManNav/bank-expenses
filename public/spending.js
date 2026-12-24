import { DEFAULT_RULES, categoryRule, gymMembershipTerms } from './categories.js';
import { explicitInsuranceCategory, insuranceDescription, isInsuranceCategory, refineInsuranceCategory, standaloneInsuranceCategory } from './insurance.js';
import { findMerchantCategory } from './merchant-directory.js';
import { genericGoogleMerchant, isPaypalCharge, normalized, transferStatus, transferWords } from './transaction-text.js';
import { emptyReport, reviewCategory } from './spending-view.js';

export { DEFAULT_RULES } from './categories.js';
export { reviewCategory, spendingSegments } from './spending-view.js';

const otherRental = /\b(?:lloguer|alquiler) (?:(?:d|de|del|dels|de la|de les|d un|d una|de un|de una) )?(?:cotxes?|coches?|vehicles?|vehiculos?|bicicletes?|bicicletas?|furgonetes?|furgonetas?|motos?|garatges?|garajes?|trasters?|trasteros?|maquinaria|material|audiovisual|fibra (?:fosca|oscura))\b|\b(?:rent a car|car rental)\b/;
const rentTerms = new Set(['lloguer', 'alquiler']);
const bonpreuServices = /\b(?:esclatoil|esclat oil|bonpreu ?esclat (?:mobilitat|energia))\b/;
const utilityConsumption = /\bconsumo? (?:(?:d|de|del) )?(?:aigua|agua|energia|energetic|energetico|electricitat|electricidad|electric|llum|luz|gas)\b/;
const heatingFuel = /\b(?:gasoil|gasoli|gasoleo) (?:de |per a |para )?calefaccion?\b/;
const amazonGateway = /\b(?:amazon pay|amzn pmts|amzn com pmts|amazon (?:com )?pmt svc)\b/;
const amazonPrime = /\b(?:amazon prime|amz prime|amzn prime|prime video)\b/;
const propertyCategories = new Set(['Rent', 'Real state', 'Property management', 'Property portals']);
const propertyDeposit = /\b(?:fianza|fianca|arras|arres|deposito de garantia|diposit de garantia|paga i senyal|pago precio vivienda|reserva (?:de |del )?(?:pis|piso|habitatge|vivienda|immoble|inmueble))\b/;
const propertyFee = /\b(?:honorarios?|honoraris|comision|comissio) (?:d |de |del |de l |de la )?(?:agencia|inmobiliari[oa]s?|immobiliari[as]?)\b/;
const residentialRent = /\b(?:mensualidad (?:del? )?alquiler|mensualitat (?:del? )?lloguer|alquiler (?:del? |de la )?(?:piso|vivienda)|lloguer (?:del? |de l )?(?:pis|habitatge)|arrendamiento de vivienda|arrendament d habitatge)\b/;
const propertyListing = /\b(?:venta y alquiler|alquiler y venta|venda i lloguer|lloguer i venda)\b/;
const energyBill = '(?:factura|rebut|recibo|consum|consumo|suministro|subministrament|tarifa) (?:(?:d|de|del|de la|de l) )?';
const lightBill = new RegExp(`\\b${energyBill}(?:luz|llum|electricidad|electricitat|electrico|electric)\\b`);
const gasBill = new RegExp(`\\b${energyBill}gas\\b|\\bgas rl [123]\\b`);
const dualBill = new RegExp(`\\b${energyBill}(?:luz|llum|electricidad|electricitat) (?:y|i) gas\\b`);
const mobileBill = /\b(?:factura|linia|linea|tarifa|quota|cuota|recarga|recarrega) (?:de )?(?:movil|mobil)\b/;
const internetBill = /\b(?:factura|quota|cuota|tarifa|optica|internet) (?:de )?fibra\b|\bfibra (?:optica|\d{2,4} ?(?:mb|mbps))\b/;
const telecomBundle = /\b(?:fibra (?:y|i) (?:movil|mobil)|(?:movil|mobil) (?:y|i) fibra)\b/;
const paidServicePlans = new Map([
  ['AI services', /\b(?:chatgpt (?:subscr|subscription|suscripcion|subscripcio|plus|pro|go|business|team|enterprise)|claude (?:pro|max)|gemini advanced|google ai (?:pro|ultra)|github copilot (?:pro|max|subscription)|perplexity pro)\b/],
  ['Online courses', /\b(?:domestika plus|coursera plus|super duolingo|duolingo max)\b/],
]);
const hospitalityContext = /\b(?:restaurants?|restaurantes?|bar|cafes?|cafeterias?|cafeteries|(?:ch|x)urreri(?:as?|es)|pizzerias?|taverna|taberna|hotel)\b/;
const taxCollection = /\b(?:aeat|agencia tributaria|organisme de gestio tributaria|orgt|impuest[oa]s? sobre (?:las )?primas de seguros?|impost(?:os)? sobre (?:les )?primes d asseguranc[ae]s?)\b/;
// Some statements join the station name directly to the abbreviation.
const stationAbbreviation = /(?<![\p{L}\p{N}.])e\.\s*s(?:\.(?![\p{L}\p{N}](?:\.|$))|(?![\p{L}\p{N}.]))/iu;
const stationWords = /\b(?:estacion|estacio|estac|est) ?(?:(?:de|del) ?)?(?:serv(?:icios?|eis?)?|srv)(?= |$)/;
const repsolStation = /\b(?:repsol cred|cred repsol)\b/;
const genericFood = /\b(?:food|foods|comida|alimentacio|alimentacion|queviures)\b/;
const charterTravel = /\b(?:vuelo|voli?|flight|boat|yacht|jet|aereo|bus) charter\b|\bcharter (?:vuelo|voli?|flight|boat|yacht|jet|aereo|bus)\b/;
const gameMerchantNameOnly = /^(?:steam|valve)(?: (?:es|esp|us|usa|gb|uk|lux|ltd|limited|inc|llc|\d{3,}))*$/;
const merchantPatterns = new Map([
  ['Groceries', /\b(?:super(?:mercats?|mercados?)? ?charter|bon ?area|corporacio alimentaria (?:de )?guissona)\b/],
  ['Bars & cafés', /\b(?:horchaterias?|orxateries?|horchatas?|orxates?|orxata|(?:frankfurt )?bon ?profit ?gava|casa ?nancy|la ?rambleta)\b/],
  ['General merchandise', /\bba[sz]ar ?oriental\b/],
  ['Clothing & footwear', /\b(?:rapid ?regidor|zee ?man)\b/],
  ['Sports & outdoors', /\bguara ?(?:mascun|deportes)\b/],
  ['Cinema', /\bmooby(?: ?cinem(?:a|as|es))?\b/],
  ['Vehicle maintenance', /\b(?:(?:itv|i t v)\b(?! (?:x|hub|player|studios?)\b)|inspeccion tecnica de vehiculos|inspeccio tecnica de vehicles)\b/],
  ['Wallapop', /\bwalla ?pop\b/],
]);
const paymentCategories = new Set(['PayPal', 'Bizum']);
const paymentMemo = /^(?:(?:general |automatic |recurring )?payment|(?:pago|pagament|compra)(?: automatic[oa])?|direct debit|domiciliacion(?: bancaria)?)$/;
const sorted = (a, b) => b.cents - a.cents || a.name.localeCompare(b.name);
const compiledDefaults = DEFAULT_RULES.map(rule => ({rule, terms: [...new Set(rule.contains.map(normalized))]}));
const authorities = compiledDefaults.filter(({rule}) => paymentCategories.has(rule.category) || rule.group === 'Taxes');
const descriptions = compiledDefaults.filter(entry => !authorities.includes(entry));
const investmentProducts = descriptions.filter(({rule, terms}) => rule.group === 'Investments' && terms.length > 0);
const charging = descriptions.find(({rule}) => rule.category === 'EV charging');
const aliasIndex = Map.groupBy(DEFAULT_RULES.flatMap(rule => rule.aliases.map(alias => {
  const term = normalized(alias);
  return {rule, term, words: term.split(' ').length};
})), ({term}) => term.split(' ')[0]);
const branchNumber = /^(\p{L}{3,})\d{2,8}$/u;
const otherFoodRule = categoryRule('Other food & drink');
const pensionMovement = /\b(?:aportacion (?:a |al )?plan de pensiones|aportacio (?:a |al )?pla de pensions|rescate (?:de |del )?plan de pensiones|rescat (?:de |del )?pla de pensions)\b/;
const investmentMemo = /\b(?:inver(?:s(?:i|io|ion|ione|ions|iones)?)?|inves(?:t(?:m|me|men|ment|ments|ing|ed|s)?)?|invert(?:ir|id[oa]s?|int|it[sa]?))\b/;
const abbreviatedInvestmentMemo = /\binv$/;
const invoiceMemo = /\b(?:invoice|factura|facturacion|facturacio|albaran|albara)\b/;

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
          winner = words === best && winner?.rule !== rule ? null : {rule, term};
          best = words;
        }
      }
    }
    if (!best) continue;
    if (fieldIndex === 0) return winner;
    if (!winner || (merchant && merchant.rule !== winner.rule)) return null;
    merchant = winner;
  }
  return merchant;
}

function refineService(rule, text, knownMerchant) {
  const {category} = rule;
  if (propertyCategories.has(category)) {
    if (propertyDeposit.test(text)) return undefined;
    if (propertyFee.test(text)) return categoryRule('Real state');
    if (residentialRent.test(text) && !propertyListing.test(text)) return categoryRule('Rent');
  }
  if (knownMerchant && category === 'Electricity & gas' && !dualBill.test(text)) {
    const light = lightBill.test(text);
    const gas = gasBill.test(text);
    if (light !== gas) return categoryRule(light ? 'Electricity suppliers' : 'Natural gas suppliers');
  }
  if (knownMerchant && category === 'Phone & internet' && !telecomBundle.test(text)) {
    const mobile = mobileBill.test(text);
    const internet = internetBill.test(text);
    if (mobile !== internet) return categoryRule(mobile ? 'Mobile providers' : 'Internet & fiber');
  }
  return rule;
}

function spendingGroups(transactions) {
  const grouped = new Map();
  for (const {kind, group, category, cents} of transactions) {
    if (kind !== 'spending' || category === reviewCategory) continue;
    if (!grouped.has(group)) grouped.set(group, {name: group, cents: 0, categories: new Map()});
    const bucket = grouped.get(group);
    bucket.cents -= cents;
    if (!bucket.categories.has(category)) bucket.categories.set(category, {name: category, cents: 0});
    bucket.categories.get(category).cents -= cents;
  }
  return [...grouped.values()].map(group => ({...group, categories: [...group.categories.values()].sort(sorted)})).sort(sorted);
}

function classifyTransaction([date, cents, party, description, evidence], index) {
  const label = `${party} ${description}`;
  const fields = [party, ...description.split(' | ')].map(normalized);
  const text = fields.filter(Boolean).join(' ');
  const bordered = ` ${fields.join(' | ')} `;
  const hasTerm = term => bordered.includes(` ${term} `);
  const fuelStation = stationAbbreviation.test(label) || stationWords.test(text) ||
    (repsolStation.test(text) && !charging.terms.some(hasTerm));
  const eligible = (rule, term) => {
    if (isInsuranceCategory(rule.category) && hospitalityContext.test(text)) return false;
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
    if (rule.category === 'Video games' && fields.some(part => gameMerchantNameOnly.test(part))) return true;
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
  const manual = cents < 0 ? categoryRule(evidence?.category) : undefined;
  const transfer = transferStatus(party, description, evidence);
  const {explicitInternal, ambiguousTraspaso} = transfer;
  const internal = transfer.internal && !manual;
  const candidate = Boolean(evidence?.transfer || transferWords.test(text));
  const investmentTransfer = cents < 0 && candidate &&
    (!ambiguousTraspaso || !evidence?.internal || evidence.decision === false) &&
    fields.slice(1).some(field => investmentMemo.test(field) ||
      (abbreviatedInvestmentMemo.test(field) && !invoiceMemo.test(text)));
  const unresolved = cents < 0 && !internal && !manual && evidence?.decision === undefined && candidate;
  let inferred = manual;
  let merchant;
  let merchantAlias;
  let descriptionRule;
  let declaredInsurance;
  let insuranceText;
  if (!inferred && !internal) {
    const pension = pensionMovement.test(text) ? categoryRule('Pensions') : undefined;
    inferred = authorities.find(matches)?.rule;
    if (!pension && (!inferred || (inferred.category === 'Taxes' && !taxCollection.test(text)))) {
      insuranceText = insuranceDescription(fields, text);
      declaredInsurance = explicitInsuranceCategory(insuranceText);
      if (declaredInsurance && (!inferred || declaredInsurance !== 'Insurance')) {
        const provider = declaredInsurance === 'Insurance' ? findAlias(fields, eligible) : undefined;
        if (isInsuranceCategory(provider?.rule.category)) merchantAlias = provider;
        inferred = merchantAlias?.rule ?? categoryRule(declaredInsurance);
      }
    }
    if (!inferred && investmentTransfer) {
      const broker = findAlias(fields, eligible)?.rule;
      inferred = pension ?? investmentProducts.find(matches)?.rule ??
        (broker?.group === 'Investments' ? broker : categoryRule('Investment transfers'));
    }
    inferred ??= (fuelStation ? categoryRule('Gas') : undefined) ?? pension ??
      (matches(charging) ? charging.rule : undefined);
    if (inferred === undefined) {
      merchantAlias = findAlias(fields, eligible);
      merchant = merchantAlias && merchantAlias.rule;
      if (merchant === undefined && !hospitalityContext.test(text)) merchant = categoryRule(standaloneInsuranceCategory(fields));
      if (merchant === undefined && hasTerm('repsol') && (lightBill.test(text) || gasBill.test(text)))
        merchant = categoryRule('Electricity & gas');
      if (merchant === undefined) descriptionRule = descriptions.find(matches)?.rule;
      inferred = merchant === undefined ? descriptionRule : merchant;
    }
  }
  const knownTransfer = (!ambiguousTraspaso && paymentCategories.has(inferred?.category)) ||
    (inferred?.group === 'Investments' && (!ambiguousTraspaso || investmentTransfer));
  const possible = unresolved && !knownTransfer;
  const genericDescription = descriptionRule && descriptionRule.group !== 'Investments' && descriptionRule.category !== 'Rent' &&
    !merchantPatterns.get(descriptionRule.category)?.test(text) && !heatingFuel.test(text);
  if (!possible && (inferred === undefined || genericDescription) && cents < 0 && !internal) {
    const descriptivePhrases = genericDescription
      ? descriptions.flatMap(({terms}) => terms.filter(hasTerm).map(term => ` ${term} `)) : [];
    // Inside a field with a spending description, require the trading name to include that wording.
    const ignoreName = descriptivePhrases.length ? (name, field) => {
      const label = ` ${field} `;
      const merchant = ` ${name} `;
      const phrases = descriptivePhrases.filter(phrase => label.includes(phrase));
      return phrases.length > 0 && !phrases.some(phrase => merchant !== phrase && merchant.includes(phrase));
    } : undefined;
    merchant = categoryRule(findMerchantCategory(party, description, {ignoreName}));
    inferred = merchant ?? inferred ?? (genericFood.test(text) ? otherFoodRule : undefined);
  }
  if (!possible && cents < 0 && !manual && !merchant && inferred?.category === 'Rent' && propertyListing.test(text)) {
    const property = categoryRule(findMerchantCategory(party, description));
    if (propertyCategories.has(property?.category)) inferred = property;
  }
  const rule = possible || !inferred ? undefined : manual ?? (isInsuranceCategory(inferred.category)
    ? categoryRule(refineInsuranceCategory(inferred.category, insuranceText ?? insuranceDescription(fields, text), declaredInsurance, merchantAlias?.term))
    : refineService(inferred, text, Boolean(merchant)));
  const kind = internal ? 'internal' : cents !== 0 && rule?.group === 'Investments' ? 'investment' : cents >= 0 ? 'credit' : 'spending';
  const creditCategory = paymentCategories.has(rule?.category) || rule?.category === 'Taxes' ? rule.category : 'Credit or zero';
  const category = {internal: 'Internal transfer', credit: creditCategory}[kind] ??
    (rule?.category ?? reviewCategory);
  const group = kind === 'spending' || kind === 'investment' || (kind === 'credit' && category !== 'Credit or zero')
    ? (rule?.group ?? reviewCategory) : '';
  let tags = kind === 'spending' ? rule?.tags ?? [] : [];
  if (category === 'Gyms & fitness' && gymMembershipTerms.some(hasTerm)) tags = [...tags, 'Subscription'];
  if (category === 'Amazon' && amazonPrime.test(text) && !tags.includes('Subscription')) tags = [...tags, 'Subscription'];
  if (kind === 'spending' && paidServicePlans.get(category)?.test(text)) tags = [...tags, 'Subscription'];
  return {date, cents, party, description, index, group, category, tags, kind, possible,
    transfer: candidate || explicitInternal, transferConcept: evidence?.transferConcept,
    manualCategory: manual?.category, decision: evidence?.decision};
}

function classifyPaypalPurchase(date, cents, index, evidence) {
  const withoutPaypal = value => value.replace(/\bpay\s?pal\b\s*[*:\-]?\s*/gi, '').trim();
  const merchant = withoutPaypal(evidence.merchant);
  const note = withoutPaypal(evidence.description);
  const youtube = /\byou ?tube ?(music ?)?premium\b/.exec(normalized(`${merchant} ${note}`));
  const product = youtube ? youtube[1] ? 'YouTube Music Premium' : 'YouTube Premium' : undefined;
  const genericMerchant = genericGoogleMerchant.test(normalized(merchant));
  const purchaseNote = genericMerchant ? note.split(' | ').filter(part => {
    const text = normalized(part);
    return !paymentMemo.test(text) && !genericGoogleMerchant.test(text);
  }).join(' | ') : note;
  const known = row => row?.kind === 'spending' && row.category !== reviewCategory && !paymentCategories.has(row.category);
  const receiptItem = (evidence.source === 'PayPal' || evidence.provider) && purchaseNote
    ? classifyTransaction([date, cents, '', purchaseNote], index) : null;
  const purchase = known(receiptItem) ? receiptItem
    : classifyTransaction([date, cents, product ?? (genericMerchant ? '' : merchant), purchaseNote], index);
  if (!known(purchase)) return null;
  return {...purchase, party: product ?? evidence.merchant, description: evidence.description};
}

function classifyBankTransaction(record, index) {
  const original = classifyTransaction(record, index);
  const reimbursement = record[4]?.reimbursement;
  if (reimbursement?.matched) return {...original, reimbursement, kind: 'reimbursed',
    category: 'Bizum reimbursement', group: '', tags: [], possible: false};
  if (reimbursement) original.reimbursement = reimbursement;
  const {date, cents, party, description, manualCategory} = original;
  const forwarded = record[4]?.receipt;
  const linked = record[4]?.paypal;
  const viaPaypal = Boolean(linked || forwarded?.source === 'PayPal' || isPaypalCharge(party, description));
  if (forwarded?.source === 'Insurance') {
    const category = forwarded.description;
    if (cents >= 0 || viaPaypal || original.kind !== 'spending' || manualCategory || original.possible ||
        !['Insurance', reviewCategory].includes(original.category) || category === 'Insurance' || !isInsuranceCategory(category)) return original;
    const rule = categoryRule(category);
    return {...original, category, group: rule.group, tags: [...rule.tags]};
  }
  if (forwarded && !viaPaypal && cents < 0 && original.kind === 'spending' && !manualCategory && !original.possible) {
    const purchase = classifyTransaction([date, cents, forwarded.merchant, forwarded.description], index);
    if (purchase.kind === 'spending' && purchase.category !== reviewCategory && !paymentCategories.has(purchase.category))
      return {...purchase, reimbursement};
  }
  if (cents >= 0 || original.kind === 'internal' || !viaPaypal) return original;
  // Classify the existing debit using PayPal's purchase details.
  if (manualCategory)
    return {...original, tags: [...new Set([...original.tags, 'PayPal'])], paypal: true};

  const receipt = forwarded?.source === 'PayPal' ? forwarded : null;
  const evidence = linked?.confirmed ? [linked] : [receipt?.description ? receipt : null, linked, linked?.provider, receipt,
    {merchant: party, description}];
  let purchase;
  for (const item of new Set(evidence)) {
    if (item && (purchase = classifyPaypalPurchase(date, cents, index, item))) break;
  }
  const details = purchase ?? linked ?? receipt;
  return {...original, party: details?.party ?? details?.merchant ?? party, description: details?.description ?? description,
    category: purchase?.category ?? reviewCategory, group: purchase?.group ?? reviewCategory,
    tags: [...new Set([...(purchase?.tags ?? []), 'PayPal'])], paypal: true, manualCategory: undefined,
    possible: !purchase && original.possible};
}

export function summarize(records) {
  if (!records.length) return emptyReport();
  const transactions = records.map(classifyBankTransaction);
  let internalTotal = 0;
  let possibleTotal = 0;
  for (const transaction of transactions) {
    if (transaction.cents < 0 && transaction.kind === 'internal') internalTotal -= transaction.cents;
    if (transaction.possible) possibleTotal -= transaction.cents;
  }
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
