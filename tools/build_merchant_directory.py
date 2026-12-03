"""Build the browser merchant directory from business censuses, insurer records and Overture Places."""

import argparse
import csv
import json
import re
import unicodedata
from collections import defaultdict
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

from service_registers import domain_companies, energy_companies, property_companies, telecom_companies

PLACE_CONFIDENCE = 0.91
HIGH_CONFIDENCE = 0.98
GEOGRAPHIC_NAMES = {
    'aravaca', 'bcn', 'collblanc', 'hospitalet', 'santa coloma',
    'canarias', 'cataluna', 'catalunya', 'el hierro', 'euskadi', 'fuerteventura', 'galicia',
    'gran canaria', 'ibiza', 'la gomera', 'la graciosa', 'la palma', 'lanzarote', 'mallorca', 'menorca', 'tenerife',
}

BARCELONA_CODES = {
    'Groceries': '1000020 1002000 1003000 1005000 1007000',
    'Bakeries': '1006000',
    'Bars & cafés': '1400001 1400002 1400004 1400005',
    'Takeaway & delivery': '1000010 1400003',
    'Stays & accommodation': '1400100',
    'Gyms & fitness': '1700310',
    'Musical instruments': '5004000',
    'Gas': '2000000',
    'Parking & tolls': '1600000',
    'Phone & internet': '1600200',
    'Pharmacy': '2002000',
    'Opticians': '7003010',
    'Electronics & appliances': '3000000 5000000',
    'Home & DIY': '3002000 3003000 3004000',
    'Clothing & footwear': '4000000 4003000',
    'Books & stationery': '5003000',
    'Beauty & personal care': '1600600 1600700 2001000',
    'Department stores': '7000000',
    'Real state': '8000000',
}
TERRASSA_CODES = {
    'Groceries': '641 6421 6422 6423 6424 6425 6426 6431 6432 6471 6472 6473 6474',
    'Bakeries': '6441 6442 6443',
    'Bars & cafés': '6711 6712 6713 6714 6715 6721 6722 6723 6731 6732',
    'Takeaway & delivery': '6779',
    'Stays & accommodation': '681 682 683 684 685 687',
    'Driving schools': '9331',
    'Gas': '6553',
    'Parking & tolls': '7511 7512',
    'Vehicle maintenance': '6912',
    'Electronics & appliances': '6532',
    'Home & DIY': '6531 6533',
    'Clothing & footwear': '6512 6513 6514 6515 6516',
    'Books & stationery': '6594',
    'Beauty & personal care': '6523 9721 9722',
    'Real state': '834',
    'Energy networks': '1515',
    'Mobile providers': '7691',
    'Phone & internet': '769',
}
ACTIVITY_CODES = {
    'Groceries': '4711 472 4721 4722 4723 4725 4729',
    'Bakeries': '4724 1071',
    'Bars & cafés': '561 5610 563 5630',
    'Stays & accommodation': '551 5510 552 5520 553 5530 559 5590',
    'Driving schools': '8553',
    'Gas': '4730',
    'Parking & tolls': '5221',
    'Vehicle maintenance': '452 4520',
    'Pharmacy': '4773',
    'Electronics & appliances': '474 4741 4742 4743 4754',
    'Home & DIY': '4751 4752 4753 4759',
    'Clothing & footwear': '4771 4772 9523',
    'Books & stationery': '4761 4762',
    'Sports & outdoors': '4764',
    'Toys & games': '4765',
    'Beauty & personal care': '4775 9602',
    'General merchandise': '4719',
    'Cinema': '5914',
    'Gyms & fitness': '9313',
    'Events, fairs & festivals': '9004',
    'Recreation & games': '9321 9329',
    'Medical & dental': '8621 8622 8623 8690',
    'Veterinary care': '7500',
    'Home services': '4321 4322 4332 8121',
    'Professional services': '6910 6920 7111 7112',
    'Travel services': '7711 7911 7912 7990',
    'Shipping & postage': '5310 5320',
    'Laundry & dry cleaning': '9601',
    'Classes & tuition': '8551 8552 8559',
    'Insurance': '6511 6512 6520 6622',
    'Real state': '6831',
    'Property management': '6832',
    'Phone & internet': '61 611 6110 612 6120 613 6130 619 6190',
    'Web & IT services': '6201 6202 6203 6209',
    'Hosting & domains': '6311',
}
PLACE_TYPES = {
    'Bars & cafés': 'restaurant bar cafe coffee_shop casual_eatery dance_club lounge brewery winery',
    'Takeaway & delivery': 'fast_food_restaurant',
    'Groceries': 'food_and_beverage_store convenience_store',
    'Bakeries': 'bakery',
    'Clothing & footwear': 'fashion_and_apparel_store',
    'Beauty & personal care': 'personal_or_beauty_service personal_care_and_beauty_store wellness_service',
    'Home & DIY': 'hardware_home_and_garden_store',
    'Stays & accommodation': 'hotel campground bed_and_breakfast resort hostel motel',
    'Vehicle maintenance': 'automotive_service vehicle_parts_store',
    'Pharmacy': 'pharmacy_and_drug_store',
    'Electronics & appliances': 'electronics_store',
    'Gyms & fitness': 'gym fitness_studio',
    'Sports & outdoors': 'sporting_goods_store',
    'General merchandise': 'second_hand_store discount_store warehouse_club_store',
    'Gas': 'gas_station',
    'Parking & tolls': 'parking parking_lot parking_garage',
    'Pet supplies': 'animal_and_pet_store',
    'Toys & games': 'toys_and_games_store',
    'Flowers & gifts': 'flowers_and_gifts_store',
    'Books & stationery': 'books_music_and_video_store office_supply_store arts_crafts_and_hobby_store printing_service',
    'Medical & dental': 'dental_clinic physical_medicine_and_rehabilitation behavioral_or_mental_health_clinic specialized_health_care diagnostics_imaging_or_lab_service vision_or_eye_care_clinic reproductive_perinatal_and_womens_care outpatient_care_facility medical_service hospital surgery',
    'Veterinary care': 'veterinary_care veterinary_clinic',
    'Home services': 'home_service building_or_construction_service',
    'Professional services': 'attorney_or_law_firm legal_service professional_service design_service',
    'Events, fairs & festivals': 'event_or_party_service music_venue theatre_venue event_venue festival_venue performing_arts_venue',
    'Recreation & games': 'amusement_park sports_and_recreation recreational_equipment_rental',
    'Museums & galleries': 'museum art_gallery',
    'Classes & tuition': 'specialty_school',
    'Travel services': 'travel_service',
    'EV charging': 'ev_charging_station',
    'Shipping & postage': 'shipping_or_delivery_service',
    'Laundry & dry cleaning': 'laundry_service',
}
PLACE_DETAIL_TYPES = {
    'Bakeries': 'bakery patisserie_cake_shop custom_cakes_shop cupcake_shop donut_shop',
    'Stays & accommodation': 'hostel motel hotel resort campground',
    'Takeaway & delivery': 'takeout_restaurant',
    'Books & stationery': 'bookstore academic_bookstore used_bookstore comic_books_store stationery_store',
    'Clothing & footwear': 'shoe_repair shoe_store',
    'Computer parts & hardware': 'computer_store computer_hardware_store',
    'Electronics & appliances': 'appliance_store',
    'Sports nutrition': 'vitamin_and_supplement_store',
    'Insurance': 'insurance insurance_agency insurance_company insurance_broker',
    'Cinema': 'movie_theater cinema',
    'Driving schools': 'driving_school',
    'Opticians': 'optician eyewear_and_opticians eyewear_store',
    'Musical instruments': 'musical_instrument_store',
    'Events, fairs & festivals': 'concert_hall music_venue performing_arts_venue festival exhibition_and_trade_fair_venue',
    'Associations & charities': 'non_governmental_association private_association charity_organization volunteer_association',
    'Real state': 'real_estate_agency real_estate_agent apartment_agent commercial_real_estate',
    'Property management': 'property_management',
    'Phone & internet': 'telecommunications_company telecommunications_service',
    'Internet & fiber': 'internet_service_provider',
    'Electricity & gas': 'electric_utility_provider natural_gas_utility_provider',
    'Water': 'water_utility_provider',
    'Web & IT services': 'web_designer software_development internet_marketing_service',
    'Hosting & domains': 'web_hosting_service',
    'Recreation & games': 'arcade amusement_arcade billiards_hall billiards_and_pool_hall pool_hall bowling_alley escape_room miniature_golf_course kids_recreation_and_party indoor_playground go_kart_track go_kart_club trampoline_park laser_tag_center ski_resort adventure_sports_center',
    'Veterinary care': 'veterinarian veterinary_clinic veterinary_hospital animal_hospital',
    'Pet supplies': 'pet_groomer pet_grooming pet_boarding_service pet_supply_store pet_store',
    'Travel services': 'travel_agency tour_operator tour_agency tour_guide car_rental_service recreational_vehicle_rental_service bike_rental',
    'Classes & tuition': 'language_school music_school private_tutor tutoring_service dance_school art_school cooking_school vocational_school vocational_and_technical_school ski_and_snowboard_school sports_school',
    'Professional services': 'accountant accounting_firm tax_preparation_service architect architecture_firm notary_public certified_public_accountant',
    'Shipping & postage': 'courier_service delivery_service post_office',
    'Laundry & dry cleaning': 'laundromat laundrette dry_cleaning laundry_service',
    'Home services': 'electrician plumber locksmith roofing_service home_cleaning_service carpenter appliance_repair_service',
    'Flowers & gifts': 'florist flower_shop gift_shop',
    'Vehicle maintenance': 'vehicle_inspection_service motor_vehicle_inspection_station auto_repair_shop tire_shop auto_parts_store',
}
NON_MERCHANT_TYPES = {
    'private_lodging', 'vacation_rental', 'vacation_home_rental', 'holiday_home', 'holiday_rental_home', 'apartment_rental',
    'tobacco_shop', 'betting_center', 'adult_entertainment', 'atm', 'automated_teller_machine',
}
LOCAL_ACTIVITY_LABELS = {
    'Bars & cafés': r'\b(?:restaurant(?:e|s|es)?|bar|cafeteria|orxateria|horchateria)\b',
    'Groceries': r'\b(?:supermercat|supermercado|queviures|carnisseria|peixateria|fruteria)\b',
    'Bakeries': r'\b(?:fleca|forn de pa|pastisseria|panaderia)\b',
    'Stays & accommodation': r'\b(?:hotel|hostal|camping|turisme rural)\b',
    'Beauty & personal care': r'\b(?:perruqueria|peluqueria|centre d estetica)\b',
    'Gas': r'\b(?:gasolinera|benzinera|estacio de servei)\b',
    'Vehicle maintenance': r'\b(?:taller mecanic|taller de reparacio de vehicles)\b',
    'Home & DIY': r'\b(?:ferreteria|bricolatge)\b',
    'Clothing & footwear': r'\b(?:botiga de roba|sabateria|reparacio de calcat)\b',
    'Pharmacy': r'\bfarmacia\b',
    'Driving schools': r'\bautoescola\b',
    'Real state': r'\b(?:agencia immobiliaria|agencia inmobiliaria|intermediacio immobiliaria|intermediacion inmobiliaria)\b',
    'Property management': r'\b(?:administracio de finques|administracion de fincas)\b',
}
GENERIC = set('''bar bars cafe cafeteria coffee restaurant restaurante restaurantes rest restoracio food take away
    menjar comer catering tap tapas tapes tapasbar taverna taberna local privat bcn barcelona terrassa catalunya
    espana spain centre central ciutat ciutatbarcelona the la las els los les l el le de d en del des i y and
    shop tienda botiga store market mini supermercat supermercado supermarkets super minimarket alimentacio
    alimentacion self autoservei forn pa pan panaderia fleca pastisseria pasteleria boleria bakery fruteria
    carnisseria carniceria peixateria fruits fruites verdura verdures bodega vins vino farmaceutica farmacia
    parafarmacia optica clinica centro escola escuela autoescuela autoescola conduccion hotel hostal hostels
    camping aparthotel apartaments apartments turistico turistico gas benzina gasolinera estacion estacio
    serveis servicios servicio servei art modas moda ropa vestir phone internet telecomunicaciones reparacio
    reparaciones telefonia peluqueria perruqueria estetica bellesa belleza nails peluqueria unisex salon
    ferreteria bricolatge parking parquing public publico garatge gimnasio gimnas fitness crossfit entrenament
    studio estudio sport wellness club equipaments equipamiento wellness centre cultural esportiu poliesportiu
    municipal instalaciones instal lacions deporte esports sa sl slne slu scp sccp s l u no name sense nom
    sn sz sin nombre actividad activitat buits oficina articulos generales varios altres merchant comercio comerc
    consult consultant consulta consultorio consultori consultor consulting consultancy asesoria assessoria gestion gestio
    compra tarjeta targeta cargo pago pagament datos dada dades identificado identificat desconocido desconegut'''.split())
PLACEHOLDER = re.compile(r'^(?:s n|sn|s d|n d|nd|n a|na|sense nom|sin nombre|no consta|sense retol|sin rotulo|'
                         r'sin datos|sense dades|'
                         r'vivienda(?: de uso)? turistic[ao]|habitatge(?: d us| us)? turistic|hut(?:b|g|l|t)?|'
                         r'comunitat de propietaris|comunidad de propietarios|parking privat|aparcament privat)\b')
DRIVING = re.compile(r'\b(?:auto ?escol(?:a|es)|auto ?escuel(?:a|as)|escola de conduccio|escuela de conduccion)\b')
FITNESS = re.compile(r'\b(?:gimnas(?:os|io|ios)?|climbing|rocodrom(?:o|s)?|boulder|crossfit|fitness|centre esportiu|centro deportivo)\b')
MUSIC_STORE = re.compile(r'\b(?:disc[os]+|disqueria|vinils?|vinil[oa]s?|vinyl|records?|record shop)\b')
LEGAL_SUFFIX = re.compile(r' (?:s l u|s l|s a|slu|sl|sccp|scp|s a u|sau)$')
REGISTER_SUFFIX = re.compile(r' (?:(?:s ?l|s ?a)(?: ?u| unipersonal)?|sociedad (?:limitada|anonima)(?: unipersonal)?)$')
PROPERTY_TYPES = {'real_estate_agent', 'real_estate_service', 'apartment_agent', 'commercial_real_estate', 'property_management'}
PROPERTY_AGENCY = re.compile(r'\b(?:inmobiliari(?:a|as)|immobiliari(?:a|es)|immobiliaris|real estate agency|realtors?)\b')
PROPERTY_MANAGEMENT = re.compile(r'\b(?:administracion de fincas|administracio de finques|property management)\b')
ASSOCIATION_LABEL = re.compile(r'\b(?:associacio|asociacion|fundacio|fundacion|federacio|federacion|ong|ongd)\b')
SERVICE_CATEGORIES = {
    'Real state', 'Property management', 'Electricity suppliers', 'Natural gas suppliers',
    'Electricity & gas', 'Energy networks', 'Mobile providers', 'Internet & fiber', 'Phone & internet', 'Telecom networks',
    'Web & IT services', 'Hosting & domains', 'Water',
}
SERVICE_GENERIC = set('''agencia agenci es inmobiliaria inmobiliarias immobiliaria immobiliaries inmo immobles
    inmuebles serveis servicios service services finques fincas estate property properties real gestion gestio
    administracion administracio company compania companyia societat sociedad grupo grup energy energia energias
    electric electricity electrica electrico electricitat electricidad gas natural luz comercializadora
    comercialitzadora distribuidora distribucio distribucion xarxa red redes network networks telecom
    telecomunicaciones telecomunicacions telecommunication telecommunications movil mobile fibra internet
    tecnologia technology consulting consultoria espana spain espanya madrid barcelona local oficina loading'''.split())


def normalized(value):
    characters = (character for character in unicodedata.normalize('NFD', value).lower()
                  if not unicodedata.category(character).startswith('M'))
    return ' '.join(''.join(character if character.isalnum() else ' ' for character in characters).split())


def locality_names(path):
    if path is None:
        return set()
    names = set()
    with ZipFile(path) as workbook:
        strings = [''.join(text.text or '' for text in entry.iterfind('.//{*}t'))
                   for entry in ElementTree.fromstring(workbook.read('xl/sharedStrings.xml'))]
        for sheet in workbook.namelist():
            if not re.fullmatch(r'xl/worksheets/sheet\d+\.xml', sheet):
                continue
            for cell in ElementTree.fromstring(workbook.read(sheet)).iterfind('.//{*}c'):
                value = cell.find('{*}v')
                if not re.fullmatch(r'D\d+', cell.get('r', '')) or cell.get('t') != 's' or value is None:
                    continue
                names.update(locality_variants(strings[int(value.text)]))
    return names - {'', 'nombre'}


def locality_variants(label):
    for variant in label.split('/'):
        name, _, article = variant.partition(',')
        yield normalized(name)
        if normalized(article) in {'a', 'as', 'el', 'els', 'es', 'l', 'la', 'las', 'les', 'los', 'o', 'os', 'sa', 'ses'}:
            yield normalized(f'{article.strip()} {name.strip()}')


def settlement_names(path):
    if path is None:
        return set()
    with ZipFile(path) as archive:
        source, = (name for name in archive.namelist() if name.lower().endswith('_sex.txt'))
        with archive.open(source) as records:
            names = set()
            for record in records:
                # INE's fixed-width register uses 11 digits for the place code and three seven-character counts.
                line = record.decode('utf-8-sig').rstrip('\r\n')
                if not line[:11].isdigit() or len(line) < 33:
                    raise ValueError(f'Unexpected population register format in {source}.')
                if line[9:11] != '99':
                    names.update(locality_variants(line[11:-21].strip()))
    return names - {''}


def usable_name(name):
    parts = name.split()
    distinctive = [word for word in parts if word not in GENERIC and any(ch.isalpha() for ch in word)]
    return (5 <= len(name) <= 80 and len(parts) <= 9 and not PLACEHOLDER.search(name) and
            any(len(word) >= 3 for word in distinctive) and (len(parts) > 1 or len(name) >= 6))


def service_name(name):
    cleaned = REGISTER_SUFFIX.sub('', re.sub(r' extinguid[ao]$', '', name))
    distinctive = [word for word in cleaned.split() if word not in SERVICE_GENERIC and any(ch.isalpha() for ch in word)]
    return cleaned if distinctive and usable_name(cleaned) else None


def named_property_service(name, detail, score):
    if detail not in PROPERTY_TYPES or score < 0.85:
        return None
    if PROPERTY_MANAGEMENT.search(name):
        return 'Property management'
    if detail != 'property_management' and PROPERTY_AGENCY.search(name):
        return 'Real state'
    return None


def rows(path, fields, delimiter=','):
    with path.open('rb') as raw:
        encoding = 'utf-16' if raw.read(2) in (b'\xff\xfe', b'\xfe\xff') else 'utf-8-sig'
    with path.open(encoding=encoding, newline='') as source:
        reader = csv.DictReader(source, delimiter=delimiter)
        if not set(fields).issubset(reader.fieldnames or []):
            raise ValueError(f'Unexpected CSV columns in {path.name}.')
        for row in reader:
            yield [row[field].strip() for field in fields]


def code_lookup(groups):
    return {code: category for category, codes in groups.items() for code in codes.split()}


def association_names(path):
    for raw, kind, status in rows(path, ('nom_entitat', 'tipus_entitat', 'estat')):
        if status != 'Inscrita' or not ASSOCIATION_LABEL.search(normalized(kind)):
            continue
        for variant in raw.split(' / '):
            name = normalized(variant)
            if ASSOCIATION_LABEL.search(name):
                yield name


def build(barcelona, sports, terrassa, diba, madrid, tourism, insurers, places, confidence,
          energy=None, telecom=None, property_register=None, domains=None, municipalities=None, associations=None):
    candidates = defaultdict(set)
    localities = locality_names(municipalities) | GEOGRAPHIC_NAMES

    def add(name, category, target=None):
        if category in SERVICE_CATEGORIES:
            name = service_name(name)
        if category and name and usable_name(name):
            name = LEGAL_SUFFIX.sub('', name)
            if name not in localities:
                (candidates if target is None else target)[name].add(category)

    categories = code_lookup(BARCELONA_CODES)
    for raw, code, active in rows(barcelona, ('Nom_Local', 'Codi_Activitat_2022', 'Codi_Principal_Activitat')):
        if active == '0':
            continue
        name = normalized(raw)
        category = categories.get(code)
        if code == '9000000' and DRIVING.search(name):
            category = 'Driving schools'
        if code == '1700320' and FITNESS.search(name):
            category = 'Gyms & fitness'
        if category == 'Musical instruments' and MUSIC_STORE.search(name):
            continue
        add(name, category)

    for raw, kind in rows(sports, ('name', 'secondary_filters_name')):
        name = normalized(raw)
        if kind == 'Fitness' or (kind == 'Instal·lacions esportives' and FITNESS.search(name)):
            add(name, 'Gyms & fitness')

    categories = code_lookup(TERRASSA_CODES)
    for raw, code, section in rows(terrassa, ('NOM_COMERCIAL', 'EPI_CODI_GRUP', 'EPI_SECCIO'), ';'):
        if section == '1':
            add(normalized(raw), categories.get(code))

    categories = code_lookup(ACTIVITY_CODES)
    labels = [(re.compile(pattern), category) for category, pattern in LOCAL_ACTIVITY_LABELS.items()]
    for raw, code, activity in rows(diba, ('NOM_COMERCIAL', 'CODI_CCAE', 'DESCRIPCIO_ACTIVITAT')):
        category = categories.get(code)
        if not code and raw:
            description = normalized(activity)
            category = next((name for pattern, name in labels if pattern.search(description)), None)
        add(normalized(raw), category)

    for raw, code, status in rows(madrid, ('rotulo', 'id_epigrafe', 'id_situacion_local'), ';'):
        if status == '1' and code != '551005':
            add(normalized(raw), categories.get(code[:4]))

    for raw, kind, status in rows(tourism, ('r_tol', 'tipus_establiment', 'estat')):
        if status == 'Alta' and not normalized(kind).startswith(('habitatge', 'llar')):
            add(normalized(raw), 'Stays & accommodation')

    for (raw,) in rows(insurers, ('NOMBRE',)):
        add(normalized(raw), 'Insurance')

    vetted = dict(candidates)
    candidates.clear()
    high_confidence = defaultdict(set)
    broad = code_lookup(PLACE_TYPES)
    specific = code_lookup(PLACE_DETAIL_TYPES)
    for raw, detail, kind, score in rows(places, ('name', 'category', 'basic_category', 'confidence')):
        if detail in NON_MERCHANT_TYPES or kind in NON_MERCHANT_TYPES:
            continue
        score = float(score)
        candidate = specific.get(detail) or broad.get(kind) if score >= confidence else None
        if not candidate and (detail not in PROPERTY_TYPES or score < 0.85):
            continue
        name = normalized(raw)
        words = name.split()
        if len(words) == 3 and words[-1] in {'es', 'espana', 'espanya', 'spain'} and words[-2] in localities:
            continue
        category = named_property_service(name, detail, score) or candidate
        if category and name.startswith('david lloyd '):
            category = 'Gyms & fitness'
        if category:
            add(name, category, high_confidence if score >= HIGH_CONFIDENCE else candidates)

    combined = candidates | high_confidence | vetted
    candidates = defaultdict(set)
    for source in (energy_companies(energy) if energy else (), telecom_companies(telecom) if telecom else (),
                   property_companies(property_register) if property_register else (), domain_companies(domains) if domains else ()):
        for raw, category in source:
            add(normalized(raw), category)

    if associations:
        for name in association_names(associations):
            if name not in combined and name not in candidates:
                add(name, 'Associations & charities')

    grouped = defaultdict(list)
    for name, assigned in sorted((combined | candidates).items()):
        if len(assigned) == 1:
            grouped[next(iter(assigned))].append(name)
    return grouped


def write(groups, output, localities=()):
    def encode(value):
        return json.dumps(value, ensure_ascii=False)

    with output.open('w', encoding='utf-8', newline='\n') as result:
        result.write('// Generated from public business directories, Banco de España and Overture Places. See README for attribution.\n')
        result.write('// Fuente: elaboración propia a partir de datos del sitio web del Banco de España (www.bde.es).\n')
        result.write('// Overture Maps Foundation and its Places data providers. CDLA-Permissive-2.0, Apache-2.0, and CC0-1.0.\n')
        result.write('export const directoryData = {\n')
        for category, names in sorted(groups.items()):
            result.write(f'  {encode(category)}: [\n')
            for start in range(0, len(names), 8):
                result.write(f'    {", ".join(map(encode, names[start:start + 8]))},\n')
            result.write('  ],\n')
        result.write('};\n')
        result.write('// Localities adapted from the INE municipality list and Nomenclátor. See README.\n')
        result.write('export const localityData = [\n')
        places = sorted(set(localities))
        for start in range(0, len(places), 8):
            result.write(f'  {", ".join(map(encode, places[start:start + 8]))},\n')
        result.write('];\n')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ('barcelona', 'sports', 'terrassa', 'diba', 'madrid', 'tourism', 'insurers', 'places', 'output'):
        cli.add_argument(name, type=Path)
    cli.add_argument('--confidence', type=float, default=PLACE_CONFIDENCE, help='Minimum Overture confidence (0 to 1).')
    cli.add_argument('--min-names', type=int, default=500_000, help='Reject undersized release exports.')
    cli.add_argument('--energy', nargs=4, type=Path, metavar=('ELECTRICITY', 'GAS', 'ELECTRIC_NETWORK', 'GAS_NETWORK'))
    cli.add_argument('--telecom', type=Path, help='CNMC public telecom ZIP export.')
    cli.add_argument('--property-register', type=Path, help='Madrid RAIN CSV.')
    cli.add_argument('--domains', type=Path, help='Directory containing the public Red.es registrar pages.')
    cli.add_argument('--municipalities', type=Path, help='INE municipal names workbook, 26codmun.xlsx.')
    cli.add_argument('--settlements', type=Path, help='INE nationwide Nomenclátor ZIP.')
    cli.add_argument('--associations', type=Path, help='Generalitat legal entities CSV with name, type and status.')
    args = cli.parse_args()
    directory = build(args.barcelona, args.sports, args.terrassa, args.diba, args.madrid, args.tourism,
                      args.insurers, args.places, args.confidence, args.energy, args.telecom, args.property_register, args.domains,
                      args.municipalities, args.associations)
    if sum(map(len, directory.values())) < args.min_names:
        raise ValueError(f'The directory has fewer than {args.min_names:,} distinct categorized merchant names.')
    localities = locality_names(args.municipalities) | settlement_names(args.settlements) | GEOGRAPHIC_NAMES
    write(directory, args.output, localities)
    print(f'{sum(map(len, directory.values())):,} unique names across {len(directory)} categories and {len(localities):,} locality labels.')
