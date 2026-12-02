// Merchant and subscription names with aliases used in payment descriptions.
const merchants = {
  Groceries: {
    Consum: ['consum'],
    BonpreuEsclat: ['bon preu', 'esclat'],
    'bonÀrea': ['bon àrea', 'bonarea'],
    Caprabo: ['caprabo'],
    'Ametller Origen': ['ametller origen', 'casa ametller'],
    Condis: ['condis'],
    Sorli: ['sorli'],
    Plusfresc: ['plusfresc', 'plus fresc'],
    Veritas: ['veritas'],
    'La Sirena': ['la sirena'],
    Novavenda: ['novavenda'],
    Valvi: ['valvi'],
    Jespac: ['jespac'],
    Keisy: ['keisy'],
    SPAR: ['spar'],
  },
  Fuel: {
    Petrolis: ['petrolis', 'petro7', 'petro 7'],
    EsclatOil: ['esclatoil', 'esclat oil', 'bonpreuesclat mobilitat', 'bonpreu esclat mobilitat'],
    Petrocat: ['petrocat'],
  },
  'Public transport': {
    'T-mobilitat': ['t-mobilitat', 'mobilitat'],
    Rodalies: ['rodalies'],
    FGC: ['ferrocarrils de la generalitat', 'fgc'],
    TMB: ['metro tmb', 'bus tmb'],
  },
  'Dining & cafés': {
    Viena: ['establiments viena'],
    'König': ['könig'],
    UDON: ['udon'],
    'Casa Carmen': ['casa carmen'],
    'Bodega Tomàs': ['bodega tomàs'],
    'Donzella de la Costa': ['donzella de la costa', 'doncella de la costa'],
    'Bistrot 1954': ['bistrot 1954'],
    'Ben Dita Trumfa': ['ben dita trumfa', 'bendita trumfa'],
  },
  Bars: {
    'El Rey del Bocata': ['el rey del bocata', 'rey del bocata'],
    'Can Paixano': ['can paixano', 'la xampanyeria'],
    'La Esquinica': ['la esquinica', 'la esquiniça'],
    'Quimet & Quimet': ['quimet quimet', 'quimet i quimet', 'quimet y quimet'],
    'Quimet d’Horta': ['quimet d’horta'],
    'Bodega d’en Rafel': ['bodega d’en rafel', 'bodega de rafel'],
    'Bar Cañete': ['bar cañete', 'cañete tapas'],
    'El Xampanyet': ['el xampanyet'],
    'Xampú Barcelona': ['xampú barcelona', 'xampú xampany'],
    'El Casino de L’Hospitalet': ['casino de l’hospitalet', 'bar el casino l’hospitalet'],
    'La Flama de Bellvitge': ['la flama bellvitge', 'la flama hospitalet'],
    'Bar Creu de Coll Favà': ['creu de coll favà'],
    'Frankfurt Hessen': ['frankfurt hessen'],
    'El Celler d’en Medir': ['el celler d’en medir'],
    'La Mar de Tapes': ['la mar de tapes'],
    'La Taverna del Port': ['la taverna del port'],
    'Botànics Badalona': ['botànics badalona'],
    'Bar Pícnic d’Or': ['pícnic d’or'],
  },
  Bakeries: {
    Turris: ['turris'],
    Santagloria: ['santagloria'],
    Granier: ['granier'],
    '365 Obrador': ['365 obrador'],
  },
  'Phone & internet': {Parlem: ['parlem'], Orange: ['orange espagne'], Yoigo: ['yoigo']},
  'Electricity & gas': {
    'Som Energia': ['som energia'], 'BonpreuEsclat Energia': ['bonpreuesclat energia', 'bonpreu esclat energia'],
    Endesa: ['endesa'], Naturgy: ['naturgy'], Iberdrola: ['iberdrola'],
  },
  Water: {
    'Aigües de Barcelona': ['aigües de barcelona', 'agbar'],
    'Aigües de Catalunya': ['aigües de catalunya'],
  },
  Opticians: {
    'Òptica Universitària': ['òptica universitària'], Cottet: ['cottet'],
    'General Òptica': ['general òptica'], 'Alain Afflelou': ['alain afflelou'],
  },
  Amazon: {Amazon: ['amazon', 'amzn', 'amznmktp', 'amazonmktplace', 'amz prime', 'prime video']},
  'Software & cloud': {
    ChatGPT: ['chatgpt subscr', 'chatgpt subscription', 'chatgpt subscripció', 'chatgpt suscripción',
      'chatgpt plus', 'chatgpt pro', 'chatgpt go', 'chatgpt business', 'chatgpt team', 'chatgpt enterprise'],
    'GitHub Copilot': ['github copilot pro', 'github copilot max', 'github copilot subscription'],
    'Microsoft 365': ['microsoft 365', 'office 365'],
    'Google One': ['google one'], iCloud: ['icloud'], 'Adobe Creative Cloud': ['adobe creative cloud'],
    'Canva Pro': ['canva pro'], 'Dropbox Plus': ['dropbox plus'],
  },
  'Streaming & music': {
    'YouTube Premium': ['youtube premium', 'youtube music premium'], 'Apple Music': ['apple music'],
  },
  'Gaming subscriptions': {
    'Game Pass': ['xbox game pass', 'pc game pass'], 'PlayStation Plus': ['playstation plus', 'ps plus'],
    'Nintendo Switch Online': ['nintendo switch online'], 'Apple Arcade': ['apple arcade'],
  },
  'Clothing & footwear': {
    Mango: ['mango'], Desigual: ['desigual'], 'Massimo Dutti': ['massimo dutti'], Munich: ['munich sports'], Zara: ['zara'],
  },
  'Electronics & appliances': {
    MediaMarkt: ['mediamarkt', 'media markt'], PcComponentes: ['pccomponentes'], 'K-tuin': ['k-tuin'], Milar: ['milar'],
  },
  'Home & DIY': {
    'Servei Estació': ['servei estació'], 'FesMés': ['fesmés', 'fes més'], 'Casa Viva': ['casa viva'],
    'Leroy Merlin': ['leroy merlin'], IKEA: ['ikea'], Textura: ['textura interiors'],
  },
  'Books & stationery': {
    Abacus: ['abacus'], Laie: ['laie'], 'La Central': ['llibreria la central'], 'Casa del Libro': ['casa del libro'],
  },
  'Sports & outdoors': {
    Decathlon: ['decathlon'], Intersport: ['intersport', 'esports ferrer'], Wala: ['wala'], Unipreus: ['unipreus'],
  },
  'Beauty & personal care': {
    Druni: ['druni'], Clarel: ['clarel'], 'KIKO Milano': ['kiko milano'], 'Freshly Cosmetics': ['freshly cosmetics'],
    Rituals: ['rituals'], Primor: ['perfumerias primor'],
  },
  'Pet supplies': {Kiwoko: ['kiwoko'], Tiendanimal: ['tiendanimal'], Miscota: ['miscota']},
  'Toys & games': {Juguettos: ['juguettos'], Drim: ['drim'], 'Tió Sam': ['tio sam']},
  'Department stores': {'El Corte Inglés': ['el corte inglés'], Fnac: ['fnac']},
  'Stays & accommodation': {
    Airbnb: ['airbnb'], 'Booking.com': ['booking com'], Sercotel: ['sercotel'], H10: ['h10 hotels'],
    'Catalonia Hotels': ['catalonia hotels'],
  },
};

const aliases = new Map(Object.entries(merchants).map(([category, entries]) => [category, Object.values(entries).flat()]));
export const merchantAliases = category => aliases.get(category) ?? [];
