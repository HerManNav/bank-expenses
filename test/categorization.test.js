import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_RULES, summarize } from '../public/spending.js';
import { findMerchantCategory } from '../public/merchant-directory.js';
import { directoryData, localityData } from '../public/merchant-directory-data.js';

const date = '2026-03-19';
const purchase = (party, description = '', evidence) => [date, -675, party, description, evidence];

test('every curated alias and category term is recognized in four statement formats', t => {
  const formats = [
    label => purchase(label),
    label => purchase('', `OPERACIÓN 8927 | COMPRA CON TARJETA EN ${label.toUpperCase()}* BCN ES 40`),
    label => purchase(`SUMUP*${label.normalize('NFD').toUpperCase()} BARCELONA`, 'Compra tarjeta'),
    label => purchase('', `PAGAMENT AMB TARGETA A ${label} 0081`),
  ];
  let tested = 0;
  for (const {category, tags, contains, aliases} of DEFAULT_RULES) {
    const rows = [...new Set([...contains, ...aliases])].flatMap(label => formats.map(format => format(label)));
    const {transactions} = summarize(rows);
    for (const row of transactions) {
      const description = `${row.party} / ${row.description}`;
      assert.equal(row.category, category === 'PayPal' ? 'Needs review' : category, description);
      if (category === 'PayPal') assert.ok(row.tags.includes('PayPal'), description);
      if (row.kind === 'spending') {
        assert.ok((tags ?? []).every(tag => row.tags.includes(tag)), description);
        assert.equal(row.possible, false, description);
      }
    }
    tested += rows.length;
  }
  t.diagnostic(`${tested.toLocaleString('en')} merchant and terminology cases`);
});

test('every spending category has equivalent Spanish and Catalan statement fixtures', () => {
  const equivalents = [
    ['PayPal', 'Pago por PayPal', 'Pagament amb PayPal'],
    ['Medical & dental', 'Consulta médica', 'Consulta mèdica'],
    ['Bizum', 'Bizum enviado', 'Bizum enviat'],
    ['Taxes', 'Tasa municipal', 'Taxa municipal'],
    ['Insurance', 'Recibo del seguro', 'Rebut de l’assegurança'],
    ['Vehicle insurance', 'Seguro del automóvil', 'Assegurança del cotxe'],
    ['Home insurance', 'Recibo del seguro de hogar', 'Rebut de l’assegurança de la llar'],
    ['Health & dental insurance', 'Seguro de salud', 'Assegurança de salut'],
    ['Life insurance', 'Póliza de vida', 'Pòlissa de vida'],
    ['Funeral insurance', 'Seguro de decesos', 'Assegurança de defuncions'],
    ['Travel insurance', 'Seguro de viaje', 'Assegurança de viatge'],
    ['Pet insurance', 'Seguro de mascotas', 'Assegurança de mascotes'],
    ['Accident & income protection', 'Seguro de baja laboral', 'Assegurança de baixa laboral'],
    ['Rent guarantee insurance', 'Seguro de impago del alquiler', 'Assegurança d’impagament del lloguer'],
    ['Legal protection insurance', 'Seguro de protección jurídica', 'Assegurança de protecció jurídica'],
    ['Business & liability insurance', 'Seguro de responsabilidad civil', 'Assegurança de responsabilitat civil'],
    ['Credit & surety insurance', 'Seguro de caución', 'Assegurança de caució'],
    ['Device insurance', 'Seguro de móvil', 'Assegurança de mòbil'],
    ['Boat insurance', 'Seguro de embarcaciones', 'Assegurança d’embarcacions'],
    ['Agricultural insurance', 'Seguro agrario combinado', 'Assegurança agrària combinada'],
    ['Meal subscriptions', 'Suscripción de platos preparados', 'Subscripció de plats preparats'],
    ['Groceries', 'Tienda de alimentación', 'Botiga d’alimentació'],
    ['Takeaway & delivery', 'Comida para llevar', 'Menjar per emportar'],
    ['Bars & cafés', 'Churrería de la plaza', 'Xurreria de la plaça'],
    ['EV charging', 'Recarga de coche eléctrico', 'Recàrrega de vehicle elèctric'],
    ['Gas', 'Est. servicio Montornés', 'Est. de servei Montornès'],
    ['Parking & tolls', 'Parquímetro zona azul', 'Parquímetre zona blava'],
    ['Vehicle maintenance', 'Cambio de neumáticos', 'Canvi de pneumàtics'],
    ['Public transport', 'Billete de autobús', 'Bitllet d’autobús'],
    ['Taxi & rideshare', 'Servicio de VTC', 'Servei de VTC'],
    ['Streaming & music', 'Suscripción de música', 'Subscripció de música'],
    ['Phone & internet', 'Cuota de telefonía móvil', 'Quota de telefonia mòbil'],
    ['Pharmacy', 'Parafarmacia del barrio', 'Parafarmàcia del barri'],
    ['Rent', 'Arrendamiento de vivienda', 'Arrendament d’habitatge'],
    ['Electricity & gas', 'Factura de la luz', 'Factura de la llum'],
    ['Water', 'Recibo del agua', 'Rebut de l’aigua'],
    ['Bakeries', 'Panadería artesanal', 'Fleca artesanal'],
    ['Opticians', 'Gafas graduadas', 'Ulleres graduades'],
    ['Sports nutrition', 'Suplementos deportivos', 'Suplements esportius'],
    ['Computer parts & hardware', 'Componentes de PC', 'Components per a PC'],
    ['Amazon', 'Compra en Amazon', 'Comanda a Amazon'],
    ['Wallapop', 'Envío de Wallapop', 'Enviament de Wallapop'],
    ['General merchandise', 'Tienda multiprecio', 'Botiga multipreu'],
    ['Clothing & footwear', 'Tienda de ropa y calzado', 'Botiga de roba i calçat'],
    ['Electronics & appliances', 'Tienda de informática', 'Botiga d’informàtica'],
    ['Home & DIY', 'Decoración del hogar', 'Decoració de la llar'],
    ['Books & stationery', 'Librería y papelería', 'Llibreria i papereria'],
    ['Sports & outdoors', 'Equipo de montaña', 'Equip de muntanya'],
    ['Beauty & personal care', 'Centro de depilación láser', 'Centre de depilació làser'],
    ['Pet supplies', 'Tienda de mascotas', 'Botiga de mascotes'],
    ['Toys & games', 'Juegos de mesa', 'Jocs de taula'],
    ['Department stores', 'Grandes almacenes', 'Grans magatzems'],
    ['Stays & accommodation', 'Alojamiento turístico', 'Allotjament turístic'],
    ['Driving schools', 'Escuela de conducción', 'Escola de conducció'],
    ['Musical instruments', 'Instrumentos musicales', 'Instruments musicals'],
    ['Events, fairs & festivals', 'Entrada para concierto', 'Entrades per a concert'],
    ['Cinema', 'Entradas de cine', 'Entrades de cinema'],
    ['Other food & drink', 'Alimentación', 'Alimentació'],
    ['Brokerage & funds', 'Fondo de inversión', 'Fons d’inversió'],
    ['Investment transfers', 'Transferencia emitida: inversión', 'Transferència emesa: inversió'],
    ['Pensions', 'Aportación al plan de pensiones', 'Aportació al pla de pensions'],
    ['Crypto investments', 'Compra de criptomonedas', 'Compra de criptomonedes'],
    ['Software & cloud', 'Suscripción de software', 'Subscripció de programari'],
    ['Gaming subscriptions', 'Suscripción de videojuegos', 'Subscripció de videojocs'],
    ['Video games', 'Compra de videojuegos', 'Compra de videojocs'],
    ['Recreation & games', 'Salón recreativo', 'Saló recreatiu'],
    ['Museums & galleries', 'Entrada museo', 'Entrada museu'],
    ['Associations & charities', 'Donativo solidario', 'Donatiu solidari'],
    ['Flowers & gifts', 'Flores y regalos', 'Flors i regals'],
    ['Veterinary care', 'Clínica veterinaria', 'Clínica veterinària'],
    ['Home services', 'Servicio de fontanería', 'Servei de lampisteria'],
    ['Professional services', 'Asesoría fiscal', 'Assessoria fiscal'],
    ['Travel services', 'Agencia de viajes', 'Agència de viatges'],
    ['Shipping & postage', 'Servicio de mensajería', 'Servei de missatgeria'],
    ['Laundry & dry cleaning', 'Lavandería', 'Bugaderia'],
    ['Classes & tuition', 'Clases de idiomas', 'Classes d’idiomes'],
    ['Gyms & fitness', 'Cuota de gimnasio', 'Quota de gimnàs'],
    ['Real state', 'Intermediación inmobiliaria', 'Intermediació immobiliària'],
    ['Property management', 'Administración de fincas', 'Administració de finques'],
    ['Property portals', 'Anuncio inmobiliario', 'Anunci immobiliari'],
    ['Electricity suppliers', 'Comercializadora eléctrica', 'Comercialitzadora elèctrica'],
    ['Natural gas suppliers', 'Comercializadora de gas natural', 'Comercialitzadora de gas natural'],
    ['Energy networks', 'Distribuidora eléctrica', 'Distribuïdora elèctrica'],
    ['Mobile providers', 'Recarga de móvil', 'Recàrrega de mòbil'],
    ['Internet & fiber', 'Internet por satélite', 'Internet per satèl·lit'],
    ['Telecom networks', 'Red mayorista de fibra', 'Xarxa majorista de fibra'],
    ['Hosting & domains', 'Renovación de dominio', 'Renovació de domini'],
    ['Cloud storage', 'Copia de seguridad en la nube', 'Còpia de seguretat al núvol'],
    ['Cybersecurity & VPN', 'Suscripción antivirus', 'Subscripció antivirus'],
    ['AI services', 'Créditos de IA', 'Crèdits d’IA'],
    ['Web & IT services', 'Consultoría informática', 'Consultoria informàtica'],
    ['Online marketplaces', 'Compra en Miravia', 'Comanda a Miravia'],
    ['Digital news & books', 'Suscripción de prensa digital', 'Subscripció de premsa digital'],
    ['Online courses', 'Curso en línea', 'Curs en línia'],
    ['Online memberships', 'Suscripción a creadores', 'Subscripció a creadors'],
  ];
  assert.deepEqual(new Set(equivalents.map(([category]) => category)), new Set(DEFAULT_RULES.map(rule => rule.category)));
  for (const [category, spanish, catalan] of equivalents) {
    const {transactions} = summarize([
      purchase('', `COMPRA CON TARJETA | ${spanish.toUpperCase()}`),
      purchase('', `PAGAMENT AMB TARGETA | ${catalan.toUpperCase()}`),
    ]);
    const expected = category === 'PayPal' ? 'Needs review' : category;
    assert.deepEqual(transactions.map(row => row.category), [expected, expected], `${spanish} / ${catalan}`);
    assert.deepEqual(transactions[0].tags, transactions[1].tags, `${spanish} / ${catalan}`);
  }
});

test('every directory name resolves as an exact label and within bank metadata', t => {
  const names = new Map(Object.entries(directoryData).flatMap(([category, entries]) =>
    entries.map(entry => [entry, category])));
  assert.ok(names.size >= 500_000, 'Distinct merchant names');
  let collisions = 0;
  for (const [name, category] of names) {
    assert.equal(findMerchantCategory(name, ''), category, `Trading name ${name}`);
    assert.equal(findMerchantCategory('', `PAGAMENT AMB TARGETA A ${name} 921978`), category, `Card label ${name}`);
    assert.equal(findMerchantCategory('', `TPV * ${name} S.L.U. 921978`), category, `Legal suffix on ${name}`);
    assert.equal(findMerchantCategory(`OP 921978 / ${name} / TRAZA Q8Z92`, ''), category, `Embedded merchant ${name}`);
    const longerName = names.get(`${name} bcn es`) ?? names.get(`${name} bcn`);
    const ambiguous = longerName && longerName !== category;
    if (ambiguous) collisions++;
    assert.equal(findMerchantCategory('', `COMPRA CON TARJETA EN ${name} BCN ES 921978`),
      ambiguous ? undefined : category, `Branch label ${name}`);
  }
  t.diagnostic(`${(names.size * 5).toLocaleString('en')} combinations across ${names.size.toLocaleString('en')} names, including ${collisions} ambiguous branch matches`);
});

test('AnWal in Hospitalet, Eskokat and vehicle inspections match distinct statement labels', () => {
  const expected = [
    ['PAGAMENT TPV 576 ANWAL HOSPITALET PRESENCIAL', 'Home & DIY'],
    ['FERRETERÍA MENAJE ANWAL 33779 BCN', 'Home & DIY'],
    ['ANWAL ALIMENTACIÓN ÁRABE', 'Groceries'],
    ['OP 456 COMERCIO ESKOKAT S.L. BCN ES', 'Recreation & games'],
    ['COMPRA 8 RETRUC BCN', 'Recreation & games'],
    ['ITV', 'Vehicle maintenance'],
    ['CÀRREC 524 I.T.V. TRAÇA 55', 'Vehicle maintenance'],
    ['INSPECCIÓ TÈCNICA DE VEHICLES', 'Vehicle maintenance'],
    ['ITVX', 'Needs review'],
    ['ITV PLAYER', 'Needs review'],
  ];
  const {transactions} = summarize(expected.map(([label]) => purchase(label)));
  for (const [index, [label, category]] of expected.entries()) {
    assert.equal(transactions[index].category, category, label);
  }
});

test('catalog matches in both bank text fields work at any position and keep word boundaries', () => {
  const expected = [
    ['UGÁRIT · CONTACTLESS RETALL', '', 'Bars & cafés'],
    ['COMPTABILITZAT 21455 · UGARIT · TERMINAL A', '', 'Bars & cafés'],
    ['Identificador d’operació AD31B', 'Dades del pagament: UGARIT; presencial', 'Bars & cafés'],
    ['OP 56242 · UGARIT SANTS · AUTORITZACIO', '', 'Bars & cafés'],
    ['CARGO NÚM. 4491 · UGARIT00421 · TRAZA X951', '', 'Bars & cafés'],
    ['OP 921978 · UGARIT · TRAZA X951', 'Reserva de hotel', 'Bars & cafés'],
    ['OP 921978 · BAKERY CAFE AUDREY · TRAZA X951', '', 'Bakeries'],
    ['REBUT 22945 · PA ARTESÀ MACXIPA · OFICINA R', '', 'Bakeries'],
    ['', 'NOTA 348 - APARTHOTEL RODELLAR - LOTE Q73A', 'Stays & accommodation'],
    ['OPERACIO TPV 12345 · BODYLAB FITNESS BARCELONA · C4TAG', '', 'Gyms & fitness'],
    ['CARGO MUGARITZTEST TERMINAL', '', 'Needs review'],
    ['TARJETA PUGARIT TRAZA ZS123', '', 'Needs review'],
    ['CARGO UGARITPLUS CONTACTLESS', '', 'Needs review'],
    ['OP 7844 - UGARIT - AUMON - TRAZA X951', '', 'Needs review'],
    ['OP CONTACTLESS', 'REBUT UGARIT TERMINAL | CARGO AUMON AUT', 'Needs review'],
    ['OP 7785 LOCALIDAD GIRONA ES', '', 'Needs review'],
    ['CARGO DEL DIA 30 TRAZA Z4K', '', 'Needs review'],
  ];
  const {transactions} = summarize(expected.map(([party, description]) => purchase(party, description)));
  for (const [index, [party, description, category]] of expected.entries()) {
    assert.equal(transactions[index].category, category, `${party} / ${description}`);
  }
});

test('real place names can follow a merchant without becoming a competing merchant', () => {
  for (const name of ['vilanova de prades', 'santa coloma de gramenet', 'rodellar', 'ciempozuelos', 'begues'])
    assert.ok(localityData.includes(name), name);
  assert.ok(localityData.length >= 50_000);
  const cases = [
    ['CA LA MONTSERRAT VILANOVA DE PES', '', 'Bars & cafés'],
    ['PRODUCTOS RALPE SL SANTA COLOMA ES', '', 'Home & DIY'],
    ['CÀRREC 5282', 'PRODUCTOS RALPE S.L. SANTA COLOMA DE GRAMENET ES', 'Home & DIY'],
    ['BODYLAB FITNESS BARCELONA ES', '', 'Gyms & fitness'],
    ['NOSTRE PA BARCELONA ES', '', 'Bakeries'],
    ['AUCAT ENT AC CUBELLESBARCELONA ES', '', 'Parking & tolls'],
    ['ZONA F CRTA COLLBLANC 97 HOSPITALET DEES', '', 'Driving schools'],
    ['SERV.TURISTICOS RODELLAR BARBASTRO ES', '', 'Stays & accommodation'],
    ['ESTACIO ESQUI PORT DEL COLA COMA I LA ES', '', 'Recreation & games'],
    ['COMPRA / INSTANTGAMING ES', '', 'Video games'],
    ['360IMPRIMIR ES', '', 'Books & stationery'],
    ['L HOSPITALET COLLBLANC CIEMPOZUELOS ES', '', 'Needs review'],
    ['OP 4562 - SANTA COLOMA ES', '', 'Needs review'],
    ['ADMINISTRACIÓ 4562', 'VILANOVA DE PES', 'Needs review'],
    ['FULE BARCELONA ES', '', 'Needs review'],
    ['BUDHAS BARCELONA ES', '', 'Needs review'],
    ['MONTSENY SUR TORREJON ES', '', 'Needs review'],
    ['OP 5282 · UGARIT · AUMON · SANTA COLOMA ES', '', 'Needs review'],
    ['Traspaso emitido a otra cuenta', 'PRODUCTOS RALPE SL SANTA COLOMA ES', 'Needs review'],
  ];
  const {transactions} = summarize(cases.map(([party, note]) => purchase(party, note)));
  cases.forEach(([party, note, category], index) =>
    assert.equal(transactions[index].category, category, `${party} / ${note}`));
});

test('seeded synthetic statements recover truncated names from public business records', t => {
  let seed = 0x7d45870a;
  const randomInt = limit => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 0x100000000 * limit);
  };
  const names = new Map(Object.entries(directoryData).flatMap(([category, entries]) =>
    entries.map(entry => [entry, category])));
  const compact = name => name.replaceAll(' ', '');
  const article = /^(?:el|els|la|las|les|los|l|o|os|a|as|sa|ses) /;
  const keys = [...names].flatMap(([name, category]) => {
    const forms = [name, compact(name), name.replace(article, ''), compact(name.replace(article, ''))];
    return [...new Set(forms)].map(form => [form, category]);
  }).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const partialCategories = (prefix, requirePartialWord = false) => {
    let low = 0;
    let high = keys.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (keys[mid][0] < prefix) low = mid + 1;
      else high = mid;
    }
    const categories = new Set();
    for (let index = low; keys[index]?.[0].startsWith(prefix); index++) {
      if (!requirePartialWord || /\p{L}/u.test(keys[index][0][prefix.length] ?? '')) categories.add(keys[index][1]);
    }
    return categories;
  };
  const containsTradingName = prefix => {
    const words = prefix.split(' ');
    return words.some((_, start) => words.slice(start).some((_, offset) =>
      names.has(words.slice(start, start + offset + 1).join(' '))));
  };
  const cities = ['BARBASTRO ES', 'SANTA COLOMA ES', 'VILANOVA DE PES', 'CIEMPOZUELOS ES', 'RODELLAR ES', 'BCN ES'];
  const categoriesCovered = new Set();
  const mismatches = [];
  const statements = [];
  const expected = [];
  let checked = 0;
  for (const [category, entries] of Object.entries(directoryData)) {
    const seen = new Set();
    for (let attempt = 0; attempt < entries.length * 2 && seen.size < 18; attempt++) {
      const source = entries[randomInt(entries.length)];
      const separated = source.replace(article, '');
      const fused = attempt % 4 === 0;
      const form = fused ? compact(separated) : separated;
      const prefix = form.slice(0, -1 - randomInt(3));
      if (seen.has(source) || compact(prefix).length < (fused ? 12 : 9) ||
          !/\p{L}{3,}$/u.test(prefix) || !/\p{L}/u.test(form[prefix.length] ?? '') ||
          containsTradingName(prefix) || partialCategories(prefix).size !== 1) continue;
      seen.add(source);
      const city = cities[randomInt(cities.length)];
      const id = 100000 + randomInt(900000);
      const raw = prefix.toUpperCase();
      const labels = [
        [`COMPRA CON TARJETA EN ${raw} ${city}`, ''],
        ['', `PAGAMENT AMB TARGETA A ${raw} ${city}`],
        [`CÀRREC ${id} / ${raw} / ${city} / TRAÇA X${id}`, ''],
      ];
      for (const [party, note] of labels) {
        const found = findMerchantCategory(party, note);
        if (found !== category) mismatches.push(`${source} → ${party || note}: expected ${category}, got ${found}`);
        statements.push(purchase(party, note));
        // A bank's explicit fuel-station label and the app's Amazon bucket take precedence over a site's activity.
        if (/\b(?:estacion de servicio|repsol cred)\b/.test(prefix)) expected.push('Gas');
        else if (prefix.startsWith('amazon loc')) expected.push('Amazon');
        else expected.push(category);
        checked++;
      }
      categoriesCovered.add(category);
    }
  }
  assert.equal(categoriesCovered.size, Object.keys(directoryData).length);
  assert.ok(checked >= 2_500, `Only ${checked} truncated descriptors generated`);
  assert.equal(mismatches.length, 0, mismatches.slice(0, 20).join('\n'));
  const {transactions} = summarize(statements);
  const integrationMismatches = transactions.flatMap(({party, description, category}, index) =>
    category === expected[index] ? [] : [`${party || description}: expected ${expected[index]}, got ${category}`]);
  assert.equal(integrationMismatches.length, 0, integrationMismatches.slice(0, 20).join('\n'));
  const listings = [...names.keys()];
  const ambiguous = new Set();
  for (let attempt = 0; attempt < 30_000 && ambiguous.size < 100; attempt++) {
    const source = listings[randomInt(listings.length)];
    const prefix = source.slice(0, 10 + randomInt(6)).trimEnd();
    if (!prefix.includes(' ') || !/^[\p{L} ]+ \p{L}{3,}$/u.test(prefix) ||
        containsTradingName(prefix) || partialCategories(prefix, true).size < 2) continue;
    ambiguous.add(prefix);
  }
  assert.equal(ambiguous.size, 100);
  for (const prefix of ambiguous) {
    assert.equal(findMerchantCategory(`PAGAMENT ${prefix.toUpperCase()} BCN ES`, ''), undefined, prefix);
  }
  t.diagnostic(`${checked.toLocaleString('en')} bank labels from real merchants in ${categoriesCovered.size} categories`);
  t.diagnostic(`${ambiguous.size} ambiguous truncations remained unresolved`);
});

test('KFC, xurrerias, Elha and Barrabés use the requested categories across statement variants', () => {
  const examples = {
    'Bars & cafés': [
      ['KFC'], ['KFC 44 BARCELONA ES'], ['KFC000125 BCN'], ['K.F.C.*0772'],
      ['', 'COMPRA TARJETA | KFC LA MAQUINISTA | BCN ES'],
      ['', 'Stripe*Kentuckyfriedchicken'], ['Kentucky Fried Chicken', 'Comanda per endur'],
      ['Xurreria'], ['XURRERÍA BONAMASSA', 'SANTA COLOMA ES'], ['Xurreries de Badalona'],
      ['', 'TPV*XURRERIA D’EN PEP BCN'], ['CHURRERÍA ARTESANA'], ['Churrerías del barrio'],
      ['Compra', 'TPV*XOCOLATERIA LA PLAÇA'], ['La Hacienda', 'XURRERIA BCN'],
      ['PIZZERIA DEL BARRI'], ['BOCATERIA DE LA PLAÇA'], ['HAMBURGUESERÍA DE LA ESTACIÓN'],
      ['McDonald’s'], ['MCDONALDS ES 037'], ['BURGERKING ES'], ['TELE-PIZZA ES'],
      ['GOIKOGRILL BCN'], ['PANS&COMPANY SANTS'], ['100MONTADITOS'], ['DOMINO’S PIZZA'],
      ['POPEYES'], ['FIVEGUYS'], ['TIMHORTONS'], ['DUNKIN COFFEE'],
    ],
    'Beauty & personal care': [
      ['ELHA'], ['ELHA DEPILACIÓ'], ['ELHA DEPILACIÓN LASER ZARAGOZA'],
      ['ELHA LÀSER CENTRE ALI BEI'], ['ELHA12035'], ['ELHADEPILACIONLASER*BCN'],
      ['ELHALASER'], ['', 'PAGAMENT CON TARGETA | SUMUP*ELHA DEPILACIO'],
      ['DEPILACIÓ LÀSER DEL BARRI'], ['PERRUQUERIA CAN PUIG'],
    ],
    'Sports & outdoors': [
      ['BARRABÉS'], ['BARRABES SKI MONTAÑA S.L.U.'], ['BARRABES ESQUÍ Y MONTAÑA'],
      ['BARRABES ESQUÍ I MUNTANYA'], ['BARRABESSKIMONTANA'], ['BARRABÉS001459 ES'],
      ['', 'TPV BARRABES.COM'], ['BARRABES', 'COMPRA ROBA I CALÇAT'],
    ],
  };
  for (const [expected, fixtures] of Object.entries(examples)) {
    const result = summarize(fixtures.map(([party, note]) => purchase(party, note)));
    assert.equal(result.needsReview.length, 0, expected);
    assert.equal(result.categorizedTotal, fixtures.length * 675, expected);
    for (const row of result.transactions)
      assert.equal(row.category, expected, `${row.party} / ${row.description}`);
  }
});

test('recognized merchants beat generic wording while payment channels and strong bank signals keep priority', () => {
  const cases = [
    ['KFC', 'Menjar per emportar', 'Bars & cafés'],
    ['XURRERIA', 'Restaurante y pastisseria', 'Bars & cafés'],
    ['ELHA DEPILACIÓ', 'Cita Centre Comercial', 'Beauty & personal care'],
    ['BARRABES ESQUI Y MONTAÑA', 'Comanda de roba', 'Sports & outdoors'],
    ['WETACA', 'Supermercat', 'Meal subscriptions'],
    ['PIZZAMARKET', 'Pizzeria', 'Takeaway & delivery'],
    ['GLOVO * KFC', 'Comanda delivery', 'Bars & cafés'],
    ['APARTHOTEL RODELLAR', 'Cafeteria', 'Stays & accommodation'],
    ['AMAZON PAY* BARRABES', '', 'Sports & outdoors'],
    ['AMZNMKTPLACE PMTS', '', 'Amazon'],
    ['PAYPAL * KFC', '', 'Bars & cafés'],
    ['Pay Pal', 'BARRABES', 'Sports & outdoors'],
    ['BIZUM', 'Bar Elha', 'Bizum'],
    ['AEAT', 'IRPF lloguer', 'Taxes'],
    ['RECIBO LINEADIRECTA', 'Seguro viaje', 'Travel insurance'],
    ['BONPREU ESCLAT ENERGIA', '', 'Electricity & gas'],
    ['CONSUM', 'Factura de consum d’aigua', 'Water'],
    ['MOBILITAT TAXI', '', 'Taxi & rideshare'],
    ['IBERDROLA RECARGA', 'Consumo marzo', 'EV charging'],
    ['Gasoil para calefacción', 'Recibo marzo', 'Electricity & gas'],
    ['Gasoli per a calefacció', 'Rebut març', 'Electricity & gas'],
    ['EST. DE SERVEI KFC', '', 'Gas'],
    ['PARKING', 'TPV E.S. SANT JORDI', 'Gas'],
  ];
  const report = summarize(cases.map(([party, note]) => purchase(party, note)));
  for (const [index, [party, note, expected]] of cases.entries())
    assert.equal(report.transactions[index].category, expected, `${party} / ${note}`);
});

test('ambiguous and lookalike names remain reviewable without inventing spending categories', () => {
  const negatives = [
    ['LINKFC'], ['XKFC01'], ['XURRERIATEST'], ['ELHARC'], ['BARRABESONLINECO'],
    ['SALSA CASA'], ['CARBARCELONA'], ['BARCELONA ES'], ['Compra tarjeta sin datos'],
    ['AMAZON PAY'], ['AMZN PMTS'], ['Consulta ChatGPT Plusvalía'],
    ['CLUB OPENAIX'], ['APPLE.COM/BILL'], ['HotelValenciaXXX'], ['DOTALDI'],
    ['COMPRA ES'], ['TPV E.S.A.'], ['LL0GUER'],
    ['', 'STRIPE | KFC | ELHA'], ['', 'KFC ELHA'], ['', 'COMPRA CON TARJETA EN LA GLACE BCN ES 921978'],
    ['KFC', 'Traspaso emitido a German'], ['BARRABES', 'Transferencia emitida', {transfer: true}],
    ['Elha', 'Nota del banco', {transfer: true}], ['Xurreria', 'Traspàs rebut', {internal: true, transfer: true}],
  ];
  const {transactions, reviewTotal} = summarize(negatives.map(args => purchase(...args)));
  assert.equal(reviewTotal, negatives.length * 675);
  for (const row of transactions)
    assert.equal(row.category, 'Needs review', `${row.party} / ${row.description}`);
});

test('classification preserves manual reviews, transfer decisions and refunds for each reported merchant', () => {
  for (const [name, automatic] of [
    ['KFC', 'Bars & cafés'], ['Xurreria', 'Bars & cafés'],
    ['Elha depilació', 'Beauty & personal care'], ['Barrabés Ski Montaña', 'Sports & outdoors'],
  ]) {
    const {transactions, internalTotal, possibleTotal, categorizedTotal} = summarize([
      purchase(name),
      purchase(name, 'Traspaso emitido a German'),
      purchase(name, 'Traspaso entre cuentas propias'),
      purchase(name, '', {transfer: true, decision: true}),
      purchase(name, 'Transferència emesa', {transfer: true, decision: false}),
      purchase(name, 'Transferència emesa', {category: 'Groceries'}),
      purchase(name, '', {category: 'Groceries', decision: true}),
      [date, 675, name, 'Devolució compra'],
      [date, 0, name, 'Anul·lació compra'],
    ]);
    assert.deepEqual(transactions.map(row => row.category), [
      automatic, 'Needs review', 'Internal transfer', 'Internal transfer',
      automatic, 'Groceries', 'Groceries', 'Credit or zero', 'Credit or zero',
    ], name);
    assert.equal(internalTotal, 1350, name);
    assert.equal(possibleTotal, 675, name);
    assert.equal(categorizedTotal, 2700, name);
  }
});
