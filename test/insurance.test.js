import assert from 'node:assert/strict';
import test from 'node:test';
import { summarize } from '../public/spending.js';
import { insuranceCategories } from '../public/insurance.js';

const date = '2026-03-19';
const debit = (party, description = '', evidence) => [date, -675, party, description, evidence];

const policyLabels = {
  'Vehicle insurance': ['Seguro del automóvil', 'Póliza de furgoneta', 'Assegurança del cotxe', 'Asseg. motocicleta', 'PÓL. AUT.', 'Motor insurance'],
  'Home insurance': ['Seguro de comunidad de propietarios', 'Multirriesgo hogar seguro', 'Assegurança de la llar', 'Pòlissa de l’habitatge', 'SEG. HOG.', 'Home insurance'],
  'Health & dental insurance': ['Póliza de asistencia sanitaria', 'Seguro dental', 'Assegurança mèdica', 'Assegurança de salut', 'SEG. MED.', 'Health insurance'],
  'Life insurance': ['Seguro de vida riesgo', 'Prima de amortización de hipoteca', 'Assegurança de vida risc', 'Pòlissa de vida', 'SEG. VIDA', 'Life insurance'],
  'Funeral insurance': ['Seguro de decesos', 'Póliza funeraria', 'Assegurança de defuncions', 'Pòlissa de sepeli', 'SEG. DEC.', 'Funeral insurance'],
  'Travel insurance': ['Seguro de asistencia en viaje', 'Póliza de cancelación de viaje', 'Assegurança d’equipatge', 'Pòlissa de viatge', 'SEG. VIAJ.', 'Travel insurance'],
  'Pet insurance': ['Seguro de responsabilidad civil para perros', 'Póliza de mascotas', 'Assegurança de responsabilitat civil per a gossos', 'Pòlissa de mascotes', 'SEG. MASC.', 'Pet insurance'],
  'Accident & income protection': ['Seguro de baja laboral', 'Póliza de protección de ingresos', 'Assegurança d’accidents', 'Pòlissa d’incapacitat temporal', 'SEG. ACC.', 'Income protection insurance'],
  'Rent guarantee insurance': ['Seguro de impago del alquiler', 'Póliza de alquiler protegido', 'Assegurança d’impagament del lloguer', 'Pòlissa de garantia de lloguer', 'SEG. IMPAGO', 'Rent guarantee insurance'],
  'Legal protection insurance': ['Seguro de defensa jurídica', 'Póliza de protección jurídica', 'Assegurança de defensa jurídica', 'Pòlissa de protecció jurídica', 'SEG. DEFENSA LEGAL', 'Legal protection insurance'],
  'Business & liability insurance': ['Seguro de responsabilidad civil profesional', 'Póliza multirriesgo comercio', 'Assegurança de responsabilitat civil', 'Pòlissa multirisc industrial', 'SEG. R.C.', 'Public liability insurance'],
  'Credit & surety insurance': ['Seguro de crédito comercial', 'Póliza de caución', 'Assegurança de crèdit comercial', 'Pòlissa de caució', 'SEG. CREDITO', 'Surety insurance'],
  'Device insurance': ['Seguro de teléfono móvil', 'Póliza de dispositivos electrónicos', 'Assegurança de mòbil', 'Pòlissa de pantalla', 'SEG. MOVIL', 'Device insurance'],
  'Boat insurance': ['Seguro de embarcaciones', 'Póliza de responsabilidad civil para veleros', 'Assegurança nàutica', 'Pòlissa d’embarcacions', 'SEG. BARCO', 'Boat insurance'],
  'Agricultural insurance': ['Seguro agrario combinado', 'Póliza de ganadería', 'Assegurança de conreus', 'Pòlissa agrària', 'SEG. AGRARIO', 'Crop insurance'],
};

test('each insurance policy type resolves in synthetic bank labels across languages and statement layouts', t => {
  const banks = ['ADEUDO SEPA', 'CÀRREC DIRECTE', 'COMPRA TARJETA', 'PAGAMENT AMB TARGETA', 'DIRECT DEBIT'];
  const places = ['SANT CELONI', 'VILANOVA DEL CAMÍ', 'SANTA COLOMA DE FARNERS', 'MÓSTOLES', 'VILANOVA DE PRADES'];
  const providers = ['', 'LÍNEA DIRECTA ASEGURADORA', 'MAPFRE', 'DKV SEGUROS', 'MUTUA DE PROPIETARIOS', 'Serra Alta Mutual, S.A.'];
  let state = 0x741bc924;
  const number = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
  const pick = values => values[number() % values.length];
  const examples = [];
  assert.deepEqual(Object.keys(policyLabels), insuranceCategories.slice(1));
  for (const [category, labels] of Object.entries(policyLabels)) {
    for (const label of labels) {
      for (let index = 0; index < 14; index++) {
        const provider = pick(providers);
        const place = pick(places);
        const action = pick(banks);
        const reference = `ZX${100000 + (number() % 600000)}`;
        const lower = index % 2 ? label.normalize('NFD').toUpperCase() : label;
        const rows = [
          debit(provider, `${action} ${reference} | ${lower} | Localitat: ${place}`),
          debit(`${action} ${reference} / ${lower} / ${place} ES`, provider),
          debit('', `${provider} S.L.U. | ${action} | ${lower} | Ref ${reference}`),
          debit(`${provider} ${place} ES 9102`, `OPERACIÓN 0001 · ${lower}`),
          debit('PAYPAL', 'Pago automático', {paypal: {merchant: provider || 'Serra Alta Mutual', description: lower, confirmed: true}}),
        ];
        examples.push([rows[index % rows.length], category]);
      }
    }
  }
  const {transactions} = summarize(examples.map(([record]) => record));
  for (const [index, [[, , party, description, evidence], category]] of examples.entries()) {
    const transaction = transactions[index];
    assert.equal(transaction.category, category, JSON.stringify({party, description, evidence}));
    assert.equal(transaction.group, 'Taxes');
    assert.ok(transaction.tags.includes('Insurance'));
  }
  t.diagnostic(`${examples.length.toLocaleString('en')} synthetic insurance labels across ${Object.keys(policyLabels).length} policy types`);
});

test('insurance aliases distinguish specialist brands, multi-line providers and misleading bank metadata', () => {
  const cases = [
    ['RECIBO LINEADIREC S.A.', 'HOG 99274 | LOCALIDAD: COCHES', 'Home insurance'],
    ['MAPFRE', 'RAMO AUT. 353332', 'Vehicle insurance'],
    ['MAPFRE', 'Seguro de coche, IVTM incluido', 'Vehicle insurance'],
    ['', 'PÒL. N. PT-819443 | PRODUCTE LLAR', 'Home insurance'],
    ['', 'POL. RC 123456', 'Business & liability insurance'],
    ['', 'TARJETA SEGHOGAR30321 BCN ES', 'Home insurance'],
    ['', 'ADEUDO ASSEGCOTXE9103', 'Vehicle insurance'],
    ['LÍNEA DIRECTA', 'Seguro de responsabilidad civil per a patinet', 'Vehicle insurance'],
    ['MAPFRE', 'Seg. de casa', 'Home insurance'],
    ['RECIBO LINEADIRECTAHOGAR20240', '', 'Home insurance'],
    ['RECIBO DKVSALUD123987', '', 'Health & dental insurance'],
    ['MAPFRE', 'AUT 335391 | REF RC-55221', 'Insurance'],
    ['MAPFRE VIDA', 'HOGAR', 'Insurance'],
    ['ZURICH HOG.', 'Rebut 77219', 'Home insurance'],
    ['PELayo', 'cuota de póliza 67525', 'Insurance'],
    ['MAPFRE', 'POL 34095 | seguro de vida | Seguro de hogar', 'Insurance'],
    ['', 'SEGURO HOGAR Y MASCOTAS', 'Insurance'],
    ['', 'ASSEGURANÇA LLAR / COTXE', 'Insurance'],
    ['OCASO', '', 'Insurance'],
    ['OCASO DEC.', 'Adeudo SEPA', 'Funeral insurance'],
    ['OCASO VIDA', 'RECIBO SEGURO', 'Life insurance'],
    ['OCASO', 'HOGAR VIVIENDAS ALQUILADAS', 'Home insurance'],
    ['D.K.V. SEG. Y REAS.', '', 'Insurance'],
    ['DKV', 'SEG. DECESOS', 'Funeral insurance'],
    ['DKV', 'ASEGURANCA DE LA LLAR', 'Home insurance'],
    ['RECIBO MUTUAL MÈDICA', '', 'Insurance'],
    ['VIDA CAIXA', '', 'Insurance'],
    ['MUTUA MADRILEÑA AUTOMOVILISTA', '', 'Insurance'],
    ['LINEA DIRECTA ASEGURADORA', '', 'Insurance'],
    ['RECIBO VIVAZ SEGUROS', '', 'Health & dental insurance'],
    ['MUTUA DE PROPIETARIOS ALQUILER CONFORT', '', 'Rent guarantee insurance'],
    ['RECIBO ALLIANZDIRECT* ES 1291', '', 'Vehicle insurance'],
    ['RECIBO QUALITASAUTO*', '', 'Vehicle insurance'],
    ['RECIBO SANITAS', '', 'Health & dental insurance'],
    ['SANITAS', 'CARGO HOSPITAL UNIVERSITARIO', 'Medical & dental'],
    ['ASISA', 'Copago consulta médica', 'Medical & dental'],
    ['BARKIBU', 'Visita veterinaria', 'Veterinary care'],
    ['SantéVet', 'Cuota mensual', 'Pet insurance'],
    ['RECIBO IATISEGUROS', '', 'Travel insurance'],
    ['HeYMoNdO 82222', '', 'Travel insurance'],
    ['ARAG', 'DEFENSA JURIDICA', 'Legal protection insurance'],
    ['ARAG', 'IMPAGO DEL ALQUILER', 'Rent guarantee insurance'],
    ['ARAG ALQUILER TEMPORADA', '', 'Legal protection insurance'],
    ['CESCE', 'Adeudo SEPA', 'Credit & surety insurance'],
    ['LIFE5 FAMILIA', '', 'Life insurance'],
    ['La Unión Alcoyana S.A. de Seguros y Reaseguros', 'HOGAR', 'Home insurance'],
    ['MOVISTAR', 'Facturación SEGURO MÓVIL', 'Device insurance'],
    ['MOVISTAR', 'FACTURA FIBRA Y MÓVIL', 'Phone & internet'],
    ['IKEA', 'Decoración del hogar', 'Home & DIY'],
    ['AIRBNB', 'RESERVA / PAGO SEGURO', 'Stays & accommodation'],
    ['BAR PELAYO', 'Compra tarjeta', 'Bars & cafés'],
    ['BAR ZURICH BCN', 'Compra tarjeta', 'Bars & cafés'],
    ['', 'PÓLIZA DE CRÉDITO 123456', 'Needs review'],
    ['', 'SEGURIDAD SOCIAL CUOTA AUTÓNOMOS', 'Needs review'],
    ['AEAT', 'IRPF 2025', 'Taxes'],
    ['AGÈNCIA TRIBUTÀRIA', 'Impost sobre primes d’assegurança de vida', 'Taxes'],
    ['', 'Impuesto sobre las primas de seguro de coche', 'Taxes'],
  ];
  const report = summarize(cases.map(([party, description]) => debit(party, description)));
  for (const [index, [party, description, expected]] of cases.entries())
    assert.equal(report.transactions[index].category, expected, `${party} / ${description}`);
});

test('references, location names and normal retail descriptions do not manufacture a policy type', () => {
  const contexts = ['CARGO ES 000053', 'PAGAMENT AMB TARGETA ES 00843', 'OP 39284', 'REF ZT-447829'];
  const fixtures = [
    ['LÍNEA DIRECTA', 'AUT 385841 | REF HOG 49483 | Localitat: La Salut', 'Insurance'],
    ['OCASO', 'DOMICILIACIÓN | AUT 744987 | LOCALIDAD: El Coche', 'Insurance'],
    ['MAPFRE', 'RECIBO SEGURO | REF RC 846922 | Carrer de la Vida', 'Insurance'],
    ['CORREDURÍA DE SEGUROS BOSC DE PONENT', 'AUT 994873 | TRAZA MED 495223', 'Insurance'],
    ['SANITAS', 'Consulta mèdica i copagament', 'Medical & dental'],
    ['DKV', 'CLÍNICA DENTAL / TRACTAMENT DENTAL', 'Medical & dental'],
    ['IKEA', 'Pagament segur / decoració de la llar', 'Home & DIY'],
    ['AIRBNB', 'Viaje seguro / alojamiento turístico', 'Stays & accommodation'],
    ['PC COMPONENTES ES', 'COMPRA DISPOSITIVO ELECTRÓNICO', 'Computer parts & hardware'],
    ['CASA VIVA', 'Compra Llar 39503', 'Home & DIY'],
    ['TAXI', 'Servicio seguro en carretera', 'Taxi & rideshare'],
    ['', 'POL. CREDIT 802281 | AUT 444919', 'Needs review'],
  ];
  const cases = fixtures.flatMap(([party, description, expected]) => contexts.flatMap(context => [
    [debit(party, `${context} | ${description}`), expected],
    [debit(party, `${description} | ${context}`), expected],
  ]));
  const {transactions} = summarize(cases.map(([record]) => record));
  for (const [index, [[, , party, description], expected]] of cases.entries())
    assert.equal(transactions[index].category, expected, `${party} / ${description}`);
});

test('insurance breakdown respects manual choices, transfer decisions and separate credits', () => {
  const report = summarize([
    debit('MAPFRE', 'Seguro de coche', {category: 'Insurance'}),
    debit('MAPFRE', 'Seguro de coche', {category: 'Home insurance'}),
    debit('MAPFRE', 'Traspaso interno emitido | SEGURO DE COCHE'),
    debit('MAPFRE', 'Traspaso interno emitido | SEGURO DE COCHE', {category: 'Vehicle insurance'}),
    debit('MAPFRE', 'Transferencia emitida | SEGURO DE COCHE'),
    [date, 675, 'MAPFRE', 'Devolución seguro de coche'],
    debit('VIDACAIXA', 'Aportación al plan de pensiones'),
  ]);
  assert.deepEqual(report.transactions.map(({category, kind}) => [category, kind]), [
    ['Insurance', 'spending'], ['Home insurance', 'spending'], ['Internal transfer', 'internal'],
    ['Vehicle insurance', 'spending'], ['Needs review', 'spending'], ['Credit or zero', 'credit'], ['Pensions', 'investment'],
  ]);
  assert.deepEqual(report.groups[0], {name: 'Taxes', cents: 2025, categories: [
    {name: 'Home insurance', cents: 675}, {name: 'Insurance', cents: 675}, {name: 'Vehicle insurance', cents: 675},
  ]});
  assert.equal(report.internalTotal, 675);
  assert.equal(report.reviewTotal, 675);
});
