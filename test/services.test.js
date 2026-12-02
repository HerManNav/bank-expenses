import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_RULES, summarize } from '../public/spending.js';
import { findMerchantCategory } from '../public/merchant-directory.js';
import { directoryData } from '../public/merchant-directory-data.js';
import { serviceMerchants } from '../public/service-catalog.js';

const debit = (party, description = '', evidence) => ['2026-03-19', -1900, party, description, evidence];

test('Spanish and Catalan provider descriptors keep housing bills, agency fees and fuel separate', () => {
  const cases = [
    ['PEPE ENERGY', 'REBUT SEPA 1234', 'Electricity & gas'],
    ['PEPEENERGY', '', 'Electricity & gas'],
    ['ENERGÍA COLECTIVA S.L.', '', 'Electricity & gas'],
    ['PEPE-ENERGY', 'Factura de l’electricitat', 'Electricity suppliers'],
    ['PEPEENERGY', 'Recibo de gas natural RL.2', 'Natural gas suppliers'],
    ['Pepe Energía', 'Factura llum i gas', 'Electricity & gas'],
    ['LUCERA', 'Factura de gas', 'Natural gas suppliers'],
    ['NATURGY', 'Factura de la luz', 'Electricity suppliers'],
    ['COMERCIALIZADORA REGULADA GAS & POWER', '', 'Electricity & gas'],
    ['COMERCIALIZADORA REGULADA GAS & POWER', 'Factura de luz', 'Electricity suppliers'],
    ['CEPSA GAS COMERCIALIZADORA', '', 'Natural gas suppliers'],
    ['GAS NATURAL FENOSA', '', 'Electricity & gas'],
    ['SOMENERGIA', '', 'Electricity suppliers'],
    ['NEDGIA CATALUNYA', 'Comptador', 'Energy networks'],
    ['E-DISTRIBUCIÓN REDES DIGITALES', 'FACTURA DE LUZ', 'Energy networks'],
    ['IBERDROLA RECARGA', 'Carregador elèctric', 'EV charging'],
    ['REPSOL LUZ Y GAS', 'Factura de gas', 'Natural gas suppliers'],
    ['REPSOL', 'Factura de gas natural', 'Natural gas suppliers'],
    ['REPSOL', 'E.S. MONTORNÈS', 'Gas'],
    ['REPSOL BUTANO', 'Bombona', 'Electricity & gas'],
    ['E.S. REPSOL', 'Cafe', 'Gas'],
    ['Gasoil para calefacción', 'Rebut', 'Electricity & gas'],
    ['BONPREU ESCLAT ENERGIA', '', 'Electricity & gas'],
    ['BONPREU ESCLAT MOBILITAT', '', 'Gas'],
    ['BONPREU ESCLAT', '', 'Groceries'],
    ['PEPEMOBILE S.L.', '', 'Phone & internet'],
    ['Pepe Mobile', 'Factura de mòbil', 'Mobile providers'],
    ['PEPEPHONE FIBRA', 'Quota mensual', 'Internet & fiber'],
    ['PEPEMOBILE', 'Fibra 600MB', 'Internet & fiber'],
    ['Pepephone', 'Fibra i mòbil', 'Phone & internet'],
    ['PEPE-MÓVIL', 'RECIBO', 'Phone & internet'],
    ['DIGI SPAIN TELECOM', 'Factura de fibra', 'Internet & fiber'],
    ['SOM CONNEXIÓ', 'Línia mòbil', 'Mobile providers'],
    ['MOVISTAR PLUS+', 'Suscripción online', 'Streaming & music'],
    ['MOVISTAR', 'Factura telefonia fixa', 'Phone & internet'],
    ['ORANGE FIBRA', '', 'Internet & fiber'],
    ['CELLNEX TELECOM ESPAÑA', '', 'Telecom networks'],
    ['ATIPIKA REAL STATE', 'RECIBO SEPA', 'Real state'],
    ['ATIPIKA REAL ESTATE', '', 'Real state'],
    ['TPV ATIPIKA LIFESTYLE PROPERTIES', 'Honoraris de l’agència', 'Real state'],
    ['Atipika', 'Mensualitat lloguer del pis', 'Rent'],
    ['Atipika', 'Comissió de l’agència per lloguer del pis', 'Real state'],
    ['TECNOCASA', 'Fianza del alquiler', 'Needs review'],
    ['ATIPIKA', 'Fiança de lloguer', 'Needs review'],
    ['ATIPIKA', 'Paga i senyal', 'Needs review'],
    ['INMOBILIARIA ATICO BILBAO VENTA Y ALQUILER DE PISOS', '', 'Real state'],
    ['FOTOCASA', 'LlOguER I VENDA', 'Property portals'],
    ['FOTOCASA', 'Anunci de lloguer', 'Property portals'],
    ['', 'Administració de finques comunitat', 'Property management'],
    ['', 'Comisión de agencia alquiler de vivienda', 'Real state'],
    ['', 'Fianza de alquiler', 'Needs review'],
    ['Alquiler Seguro', '', 'Real state'],
  ];
  const {transactions} = summarize(cases.map(([party, note]) => debit(party, note)));
  for (const [index, [party, note, category]] of cases.entries())
    assert.equal(transactions[index].category, category, `${party} / ${note}`);
});

test('online bills distinguish services from platforms, purchases and subscription plans', () => {
  const cases = [
    ['OPENAI *CHATGPT SUBSCR', 'AI services', true],
    ['OPEN AI API CREDIT', 'AI services', false],
    ['CLAUDE PRO', 'AI services', true],
    ['ANTHROPIC API CONSUM', 'AI services', false],
    ['GITHUB COPILOT PRO+', 'AI services', true],
    ['GOOGLE *GOOGLE ONE', 'Cloud storage', true],
    ['GOOGLE CLOUD PLATFORM', 'Hosting & domains', false],
    ['DROPBOX PLUS', 'Cloud storage', true],
    ['APPLE ICLOUD+', 'Cloud storage', true],
    ['MICROSOFT AZURE SUBSCRIPTION', 'Hosting & domains', false],
    ['MSFT OFFICE 365', 'Software & cloud', true],
    ['AMAZON WEB SERVICES', 'Hosting & domains', false],
    ['AMZN MKTP ES', 'Amazon', false],
    ['AMZ*PRIME', 'Amazon', true],
    ['AMAZON MUSIC UNLIMITED', 'Streaming & music', true],
    ['NORD VPN', 'Cybersecurity & VPN', false],
    ['C.D.MON DOMAIN', 'Hosting & domains', false],
    ['CDMON REGISTRE DE DOMINI', 'Hosting & domains', false],
    ['RAIOLANETWORKS', 'Hosting & domains', false],
    ['DOMESTIKA PLUS', 'Online courses', true],
    ['DUOLINGO', 'Online courses', false],
    ['DIARI ARA', 'Digital news & books', false],
    ['STORYTEL', 'Digital news & books', false],
    ['PATREON', 'Online memberships', false],
    ['MIRAVIA', 'Online marketplaces', false],
    ['PAYPAL *PEPE ENERGY', 'Electricity & gas', false],
    ['BIZUM ATIPIKA', 'Bizum', false],
    ['APPLE.COM/BILL', 'Needs review', false],
    ['GOOGLE PLAY', 'Needs review', false],
    ['AMAZON PAY', 'Needs review', false],
    ['STRIPE COM', 'Needs review', false],
    ['WE TRANSFER MONEY', 'Needs review', false],
    ['WETRANSFER', 'Cloud storage', true],
  ];
  const {transactions} = summarize(cases.map(([name]) => debit(name)));
  for (const [index, [name, category, subscription]] of cases.entries()) {
    assert.equal(transactions[index].category, category, name);
    assert.equal(transactions[index].tags.includes('Subscription'), subscription, name);
  }
});

test('provider names that overlap or lack purchase context remain reviewable', () => {
  const {transactions} = summarize([
    debit('PEPE'),
    debit('PEPEENERGYLAB'),
    debit('ATIPIKAL'),
    debit('ATYPIKAWARE'),
    debit('FIBRA'),
    debit('PROPERTY'),
    debit('PERSONAL', 'Traspaso emitido a Pepe Energy'),
    debit('ATIPIKA', 'Transferencia emitida', {transfer: true}),
    debit('', 'STRIPE | ATIPIKA | PEPEMOBILE'),
    debit('ATIPIKA', 'Traspàs entre comptes propis'),
    debit('ATIPIKA', 'Pagament de la fiança', {category: 'Rent'}),
    debit('PEPEMOBILE', '', {category: 'Electricity & gas'}),
  ]);
  assert.deepEqual(transactions.map(row => row.category), [
    'Needs review', 'Needs review', 'Needs review', 'Needs review', 'Needs review', 'Needs review',
    'Needs review', 'Needs review', 'Needs review', 'Internal transfer', 'Rent', 'Electricity & gas',
  ]);
});

test('stored real estate agency assignments appear as Real state without reclassification', () => {
  const {transactions, groups} = summarize([
    debit('UNRECOGNIZED MERCHANT', '', {category: 'Real estate agencies'}),
    debit('UNRECOGNIZED MERCHANT', '', {category: 'Real state'}),
  ]);
  assert.deepEqual(transactions.map(({category, manualCategory}) => [category, manualCategory]),
    [['Real state', 'Real state'], ['Real state', 'Real state']]);
  assert.deepEqual(groups, [{name: 'Housing & bills', cents: 3800, categories: [{name: 'Real state', cents: 3800}]}]);
});

test('registered service company names and curated brand categories are present in the generated catalog', () => {
  const knownCategories = new Set(DEFAULT_RULES.map(rule => rule.category));
  assert.ok(Object.keys(serviceMerchants).every(category => knownCategories.has(category)));
  const expectedCoverage = {
    'Real state': 6_000, 'Property management': 400, 'Electricity suppliers': 500, 'Natural gas suppliers': 100,
    'Energy networks': 300, 'Electricity & gas': 200, 'Phone & internet': 2_000, 'Mobile providers': 25,
    'Internet & fiber': 300, 'Telecom networks': 225, 'Hosting & domains': 95, 'Web & IT services': 120,
  };
  for (const [category, minimum] of Object.entries(expectedCoverage))
    assert.ok(directoryData[category].length >= minimum, category);
  for (const [label, expected] of [
    ['Comercializadora Eléctrica de Cádiz S.A.U.', 'Electricity suppliers'],
    ['Suministradora Eléctrica de Cádiz', 'Energy networks'],
    ['Energía Colectiva S.L.', 'Electricity & gas'],
    ['Pepemobile S.L.', 'Phone & internet'],
    ['Nedgia Castilla y León S.A.', 'Energy networks'],
  ]) {
    assert.equal(findMerchantCategory(label, ''), expected, label);
    assert.equal(summarize([debit(label)]).transactions[0].category, expected, label);
  }
});
