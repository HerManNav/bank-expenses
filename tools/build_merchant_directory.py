"""Build the browser merchant directory from published Spanish business directories."""

import argparse
import csv
import json
import re
import unicodedata
from collections import defaultdict
from pathlib import Path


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
    sn sz sin nombre actividad activitat buits oficina articulos generales varios altres'''.split())
PLACEHOLDER = re.compile(r'^(?:s n|sn|s d|n d|nd|n a|na|sense nom|sin nombre|no consta|sense retol|sin rotulo|'
                         r'vivienda(?: de uso)? turistic[ao]|habitatge(?: d us| us)? turistic|hut(?:b|g|l|t)?|'
                         r'comunitat de propietaris|comunidad de propietarios|parking privat|aparcament privat)\b')
DRIVING = re.compile(r'\b(?:auto ?escol(?:a|es)|auto ?escuel(?:a|as)|escola de conduccio|escuela de conduccion)\b')
FITNESS = re.compile(r'\b(?:gimnas(?:os|io|ios)?|climbing|rocodrom(?:o|s)?|boulder|crossfit|fitness|centre esportiu|centro deportivo)\b')
MUSIC_STORE = re.compile(r'\b(?:disc[os]+|disqueria|vinils?|vinil[oa]s?|vinyl|records?|record shop)\b')
LEGAL_SUFFIX = re.compile(r' (?:s l u|s l|s a|slu|sl|sccp|scp|s a u|sau)$')


def normalized(value):
    characters = (character for character in unicodedata.normalize('NFD', value).lower()
                  if not unicodedata.category(character).startswith('M'))
    return ' '.join(''.join(character if character.isalnum() else ' ' for character in characters).split())


def usable_name(name):
    parts = name.split()
    distinctive = [word for word in parts if word not in GENERIC and any(ch.isalpha() for ch in word)]
    return (5 <= len(name) <= 80 and len(parts) <= 9 and not PLACEHOLDER.search(name) and
            any(len(word) >= 3 for word in distinctive) and (len(parts) > 1 or len(name) >= 6))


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


def build(barcelona, sports, terrassa, diba, madrid, tourism):
    candidates = defaultdict(set)

    def add(name, category):
        if category and usable_name(name):
            candidates[LEGAL_SUFFIX.sub('', name)].add(category)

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

    grouped = defaultdict(list)
    for name, assigned in sorted(candidates.items()):
        if len(assigned) == 1:
            grouped[next(iter(assigned))].append(name)
    return grouped


def write(groups, output):
    def encode(value):
        return json.dumps(value, ensure_ascii=False)

    with output.open('w', encoding='utf-8', newline='\n') as result:
        result.write('// Generated from public commercial and sports directories. See README for attribution.\n')
        result.write('export const directoryData = {\n')
        for category, names in sorted(groups.items()):
            result.write(f'  {encode(category)}: [\n')
            for start in range(0, len(names), 8):
                result.write(f'    {", ".join(map(encode, names[start:start + 8]))},\n')
            result.write('  ],\n')
        result.write('};\n')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ('barcelona', 'sports', 'terrassa', 'diba', 'madrid', 'tourism', 'output'):
        cli.add_argument(name, type=Path)
    args = cli.parse_args()
    directory = build(args.barcelona, args.sports, args.terrassa, args.diba, args.madrid, args.tourism)
    if sum(map(len, directory.values())) < 50_000:
        raise ValueError('The directory has fewer than 50,000 distinct categorized merchant names.')
    write(directory, args.output)
    print(f'{sum(map(len, directory.values())):,} unique names across {len(directory)} categories.')
