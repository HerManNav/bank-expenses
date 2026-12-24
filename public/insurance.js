const productTerms = {
  'Vehicle insurance': 'auto(?:s|movil(?:es)?)?|coches?|cotxes?|motos?|motociclet[ae]s?|motocicles?|turismos?|vehiculos?|vehicles?|ciclomotors?|ciclomotores?|furgonet[ae]s?|biciclet[ae]s?|bicis?|patinet(?:e|es|s)?|movilidad personal|mobilitat personal|car|motor|asistencia en carretera|assistencia en carretera|danos propios',
  'Home insurance': 'hog(?:ar)?|llar|cas[ae]s?|viviendas?|habitatges?|continente y contenido|continent i contingut|multirriesgo hogar|multirisc llar|comunidad(?:es)? de propietarios|comunitat(?:s)? de propietaris|home|household',
  'Health & dental insurance': 'salud|salut|medic[aoe]s?|dental(?:es|s)?|asistencia sanitaria|assistencia sanitaria|health|medical',
  'Life insurance': 'vida(?: risc| riesgo)?|life|amortizacion de hipoteca|amortitzacio d hipoteca',
  'Funeral insurance': 'dec(?:esos?|essos?)?|defuncion(?:es)?|defuncio(?:ns)?|funerari[oa]s?|sepelio|sepeli|funeral',
  'Travel insurance': 'viaj(?:e|es)?|viatg(?:e|es)?|asistencia en viaj(?:e|es)|assistencia en viatg(?:e|es)|cancelacion de viaje|cancel lacio del viatge|cancel lacio de viatge|equipajes?|equipatges?|travel',
  'Pet insurance': 'masc(?:ot[ae]s?)?|animals? domestics?|animales? domesticos?|perr[oa]s?|gatos?|gossos?|gats?|pet(?:s)?|veterinari[oa]',
  'Accident & income protection': 'acc(?:idente(?:s)?|ident(?:s)?)?|baja laboral|baixa laboral|incapacidad(?: temporal)?|incapacitat(?: temporal)?|invalidez|invalidesa|proteccion de ingresos|proteccio d ingressos|proteccion de pagos|proteccio de pagaments|income protection|personal accident',
  'Rent guarantee insurance': 'impago(?: del? alquiler)?|impagament(?: del? lloguer)?|alquiler protegido|lloguer protegit|garantia de alquiler|garantia de lloguer|rent guarantee',
  'Legal protection insurance': 'defensa juridica|proteccion juridica|proteccio juridica|defensa legal|legal protection',
  'Business & liability insurance': 'responsabilidad civil|responsabilitat civil|r c|rc|multirriesgo (?:comercio|industrial|empresa|negocio)|multirisc (?:comerc|industrial|empresa|negoci)|comercio|comerc|empresas?|negocios?|negocis?|pymes?|autonomos?|autonoms?|professional indemnity|public liability|business',
  'Credit & surety insurance': 'credito y caucion|credit i caucio|credito(?: comercial)?|credit(?: comercial)?|caucion|caucio|surety',
  'Device insurance': 'movil(?:es)?|mobil(?:s)?|telefonos?|telefons?|tablets?|dispositivos?(?: electronicos?)?|dispositius?(?: electronics?)?|pantallas?|pantalles?|mobile phone|device',
  'Boat insurance': 'embarcacion(?:es)?|embarcacio(?:ns)?|barcos?|vaixells?|veleros?|velers?|nautic[oa]s?|boat|yacht',
  'Agricultural insurance': 'agrari[oa]s?|agricol[ae]s?|pecuari[oa]s?|cultivos?|conreus?|ganaderia|ramaderia|crop|farm|agricultural',
};

export const insuranceCategories = ['Insurance', ...Object.keys(productTerms)];
const insuranceCategorySet = new Set(insuranceCategories);
export const isInsuranceCategory = category => insuranceCategorySet.has(category);

// Whole product names and specialist trading names. Multi-line insurers are listed under Insurance.
export const insuranceAliases = {
  'Vehicle insurance': [
    'qualitas auto', 'qualitasauto', 'qualitas auto seguros', 'balumba', 'balumba seguros',
    'allianz direct', 'allianzdirect', 'amv moto', 'amv seguros moto', 'amv hispania moto',
    'mutua madrilena auto', 'mapfre automoviles', 'mapfre autos', 'mapfre motor',
    'linea directa coche', 'lineadirecta auto', 'linea directa moto', 'linia directa cotxe', 'lineadirectaauto', 'mapfreautos',
    'klinc auto', 'klinc moto', 'zurich motor', 'fenix directo auto', 'direct seguros auto',
    'pelayo auto', 'pelayo coche', 'pelayo moto', 'verti coche', 'reale auto', 'zurich coche',
    'linea directa movilidad personal', 'linea directa patinetes', 'linea directa bicis',
  ],
  'Home insurance': [
    'caser hogar', 'caser llar', 'mapfre hogar', 'ocaso hogar', 'ocaso hogar directo', 'santalucia hogar',
    'linea directa hogar', 'lineadirecta hogar', 'lineadirectahogar', 'linia directa llar', 'zurich hogar', 'allianz hogar',
    'axa hogar', 'adeslas hogar', 'segurcaixa hogar', 'segurcaixa llar', 'sabadell hogar', 'sabadell zurich hogar',
    'bbva allianz hogar', 'santander mapfre hogar', 'dkv hogar', 'helvetia hogar', 'reale hogar', 'occident llar', 'fiatc llar',
  ],
  'Health & dental insurance': [
    'sanitas seguros', 'sanitas s a de seguros', 'sanitas salud', 'sanitas mas salud', 'sanitas prima', 'sanitas blua',
    'sanitas dental seguro', 'asisa dental seguro', 'asisa seguro medico', 'asisa salud', 'asisa asistencia sanitaria',
    'dkv salud', 'dkvsalud', 'd k v salud', 'dkv integral', 'dkv mundisalud', 'dkv fmedic', 'caser salud', 'caser dental',
    'adeslas salud', 'segurcaixa adeslas salud', 'adeslas plena', 'adeslas plena plus', 'adeslas go', 'adeslas dental seguro',
    'assistencia sanitaria collegial', 'assistencia sanitaria col legial', 'igualatorio medico quirurgico', 'imq salud',
    'axa salud', 'aegon salud', 'cigna healthcare', 'cigna salud', 'asefa salud', 'fiatc medifiatc', 'medifiatc',
    'vivaz seguros', 'vivaz salud', 'vivaz seguros de salud', 'linea directa salud', 'lineadirecta salud', 'linia directa salut',
  ],
  'Life insurance': [
    'life5', 'life 5 seguros', 'getlife', 'get life seguros', 'mapfre vida', 'mapfrevida', 'zurich vida', 'reale vida', 'generali vida',
    'axa aurora vida', 'axa vida protect', 'pelayo vida', 'santalucia vida', 'almudena vida', 'ocaso vida', 'fiatc vida',
    'santander vida', 'bbva vida', 'sabadell vida', 'ban sabadell vida', 'abanca vida', 'ibercaja vida',
    'kutxabank vida', 'unicaja vida', 'cajamar vida', 'rga vida', 'aegon vida', 'metlife vida',
  ],
  'Funeral insurance': [
    'ocaso decesos', 'ocasodecesos', 'santalucia decesos', 'santa lucia decesos', 'mapfre decesos', 'nortehispana decesos',
    'almudena decesos', 'meridiano decesos', 'preventiva decesos', 'aura decesos', 'dkv buen legado',
    'dkv proteccion familiar', 'dkv decesos', 'expertia seguros de decesos', 'expertia decesos',
  ],
  'Travel insurance': [
    'iati seguros', 'iati viaje', 'iati insurance', 'iati mochilero', 'iati escapadas', 'iatiseguros',
    'intermundial', 'inter mundial seguros', 'heymondo', 'mondo seguros', 'chapka seguros', 'chapka assurance',
    'chapka travel', 'chapka cap asistencia', 'columbus travel insurance', 'ergo travel insurance', 'ergo viaje',
    'arag viaje', 'arag asistencia viaje', 'allianz travel', 'axa travel insurance',
  ],
  'Pet insurance': [
    'barkibu', 'barkibu seguros', 'santevet', 'sante vet', 'petplan', 'pet plan seguros', 'mapfre mascotas',
    'linea directa mascotas', 'lineadirecta mascotas', 'santalucia mascotas', 'caser mascotas', 'fiatc mascotes',
  ],
  'Accident & income protection': [
    'axa accidentes', 'mapfre accidentes', 'surne baja laboral', 'prevision mallorquina baja laboral',
    'previsora general baixa laboral', 'mutual medica incapacidad temporal', 'fiatc accidentes', 'metlife accidentes',
  ],
  'Rent guarantee insurance': ['arag impago alquiler', 'arag impago de alquiler', 'mapfre impago alquiler',
    'mutua propietarios impago alquiler', 'mutua de propietarios impagament', 'occident impago alquiler', 'caser impago alquiler',
    'mutua propietarios alquiler confort', 'mutua de propietarios alquiler confort'],
  'Legal protection insurance': ['arag defensa juridica', 'das defensa juridica', 'arag proteccio juridica',
    'das proteccion juridica', 'arag alquiler temporada'],
  'Business & liability insurance': ['hiscox responsabilidad civil', 'axa xl responsabilidad civil', 'mapfre rc profesional',
    'fiatc responsabilitat civil', 'allianz responsabilidad civil', 'chubb responsabilidad civil'],
  'Credit & surety insurance': ['credito y caucion', 'atradius credito', 'allianz trade', 'euler hermes',
    'cesce', 'compania espanola de seguros de credito a la exportacion', 'cesce seguro credito', 'cesce seguro caucion',
    'solunion seguro de credito', 'coface seguro de credito'],
  'Device insurance': ['movistar seguro movil', 'telefonica seguro movil', 'orange seguro movil', 'vodafone care seguro',
    'orange seguro dispositivo', 'chubb seguro movil'],
  'Boat insurance': ['fiatc embarcaciones', 'fiatc nautica', 'fiatc embarcacions', 'mapfre embarcaciones', 'allianz nautica'],
  'Agricultural insurance': ['agroseguro', 'agro seguro', 'agroseguro combinado', 'agroseguro seguros agrarios', 'mapfre seguros agrarios'],
};

const policyLabel = '(?:seguros?|seg|asseguranc[ae]s?|aseguranza|asseg|assurances?|insurance|ins|polizas?|poliss[ae]s?|pol|policies|policy|primas?|multirriesgo|multirisc)';
const article = '(?:(?:de|del|dels|d|para|per a|para el|for) )?(?:(?:la|las|les|el|los|l|un|una|tu|su|teu|seu|vostre|your) )?';
const joinedLabel = '(?:seg(?:uro)?|asseg)';
const policyWord = new RegExp(`\\b${policyLabel}\\b`);
const joinedPolicyWord = new RegExp(`\\b${joinedLabel}[a-z]`);
const productEnd = '(?:\\b|(?=\\d{3,}\\b))';
const genericPremium = /\b(?:(?:recibo|rebut|cargo|carrec|prima|poliza|polissa|cuota|quota|renovacion|renovacio|adeudo) (?:(?:de|d|del|de la|de l) )?|(?:pago|pagament) (?:de|d|del|de la|de l) )(?:seguros?|asseguranc[ae]s?|insurance)\b|\b(?:compan[yi]a (?:de )?seguros|companyia (?:d )?assegurances|correduria de seguros|corredoria d assegurances|seguros? multirriesgo|asseguranc[ae]s? multirisc)\b/;
const weakCreditReference = /\b(?:pol|poliza|polissa) (?:de )?(?:credito|credit)\b/;
const clinicalCare = /\b(?:copag(?:o|ament)|hospital(?: universitar(?:io|i))?|clinica|consulta (?:medica|dental|veterinaria)|visita (?:medica|dental|veterinaria)|centro medico|centre medic|tractament dental|tratamiento dental|sessio de fisioterapia|sesion de fisioterapia)\b/;
const bankPrefix = /^(?:(?:recibo|rebut|cargo|carrec|adeudo(?: sepa)?|domiciliacion(?: sepa)?|domiciliacio(?: sepa)?|pos|tpv|compra(?: con tarjeta)?|pagament(?: amb targeta)?)(?: (?:de|en|a))? )/;
const shortInsurer = /^(zurich|reale|pelayo|ocaso|santa ?lucia|mgs|amv|imq|sanitas)\b(?: (.+))?$/;
const receiptSuffix = /^(?:(?:es|s a u|s a|sa|sau|espana|bcn|barcelona|madrid|\d{3,})(?: |$))*$/;
const locationField = /^(?:localidad|localitat|municipio|municipi|ciudad|ciutat|provincia|calle|carrer|address) /;
const bankReference = /\b(?:ref|referencia|traza|traca|autorizacion|autoritzacio) (?:[a-z]{2,6} )?\d{3,}\b/g;
const policyReference = /\b(pol|poliza|polissa|policy) (?:(?:n|num|numero|ref) (?:[a-z]{1,4} ?)?|[a-z]{1,4})?\d{4,}\b/g;
const productField = '(?:ramo|product[eo]|modalidad|modalitat)';
const liability = '(?:responsabilidad civil|responsabilitat civil|rc|r c) (?:(?:de|para|per a) )?';
const liabilityTypes = new Set(['Vehicle insurance', 'Pet insurance', 'Boat insurance']);
const targetedLiability = new RegExp(`\\b${liability}(?:${[...liabilityTypes].map(category => productTerms[category]).join('|')})${productEnd}`);
const shortProductTerms = {'Vehicle insurance': 'aut', 'Health & dental insurance': 'med'};
const productPatterns = Object.entries(productTerms).map(([category, terms]) => {
  const body = `(?:${terms})`;
  const declared = `(?:${[terms, shortProductTerms[category]].filter(Boolean).join('|')})`;
  const prefix = liabilityTypes.has(category) ? `(?:${liability})?` : '';
  return {
    category,
    explicit: new RegExp(`\\b(?:${policyLabel} (?:${productField} )?${article}${prefix}${declared}|${joinedLabel}${declared}|${body} (?:insurance|policy))${productEnd}`),
    following: new RegExp(`^(?: (?:y|i|and|e))? ${article}${body}${productEnd}`),
    named: new RegExp(`\\b(?:${prefix}${body}|${productField} ${declared})${productEnd}`),
  };
});
const targetedLiabilityPatterns = productPatterns.filter(({category}) => category !== 'Business & liability insurance');

function uniqueProduct(patterns, text) {
  const products = patterns.filter(({named}) => named.test(text));
  return products.length === 1 ? products[0].category : products.length > 1 ? 'Insurance' : undefined;
}

export function insurancePolicyLabel(text) {
  if (!policyWord.test(text) && !joinedPolicyWord.test(text)) return undefined;
  const patterns = targetedLiability.test(text) ? targetedLiabilityPatterns : productPatterns;
  const policyText = text.replace(policyReference, '$1').replace(weakCreditReference, '');
  const matches = patterns.flatMap(({category, explicit}) => {
    const match = explicit.exec(policyText);
    return match ? [{category, after: policyText.slice(match.index + match[0].length)}] : [];
  });
  if (!matches.length) return undefined;
  if (matches.length > 1) return null;
  const [{category, after}] = matches;
  return patterns.some(pattern => pattern.category !== category && pattern.following.test(after)) ? null : category;
}

export function explicitInsuranceCategory(text) {
  const category = insurancePolicyLabel(text);
  return category === null ? 'Insurance' : category ?? (genericPremium.test(text) ? 'Insurance' : undefined);
}

export function namedInsuranceCategory(text) {
  return uniqueProduct(targetedLiability.test(text) ? targetedLiabilityPatterns : productPatterns, text);
}

export function insuranceDescription(fields, text) {
  return fields.some(field => locationField.test(field))
    ? fields.filter(field => !locationField.test(field)).join(' ') : text;
}

export function standaloneInsuranceCategory(fields) {
  for (const field of fields) {
    const match = shortInsurer.exec(field.replace(bankPrefix, ''));
    if (!match) continue;
    if (receiptSuffix.test(match[2] ?? '')) return match[1] === 'sanitas' ? 'Health & dental insurance' : 'Insurance';
    if (uniqueProduct(productPatterns, match[2]) || (match[1] === 'sanitas' && clinicalCare.test(match[2])))
      return 'Insurance';
  }
}

export function refineInsuranceCategory(category, text, explicit, providerAlias) {
  if (explicit && explicit !== 'Insurance') return explicit;
  if (!explicit && clinicalCare.test(text))
    return /\bveterinari[oa]\b/.test(text) ? 'Veterinary care' : 'Medical & dental';
  const patterns = targetedLiability.test(text) ? targetedLiabilityPatterns : productPatterns;
  // Product words inside a generic provider's legal name are not evidence about the policy.
  const withoutReferences = text.replace(bankReference, ' ');
  const description = providerAlias ? ` ${withoutReferences} `.replaceAll(` ${providerAlias} `, ' ') : withoutReferences;
  const product = uniqueProduct(patterns, description);
  if (!product || product === category) return category;
  return category === 'Insurance' ? product : 'Insurance';
}
