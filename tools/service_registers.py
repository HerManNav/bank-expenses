"""Extract company names and service roles from public Spanish registers."""

import csv
import io
import re
import zipfile
from collections import defaultdict
from html import unescape
from html.parser import HTMLParser


_COMPANY_NUMBER = re.compile(r'^[A-HJNP-SUVW]\d{7}[0-9A-J]$')


def company_number(value):
    number = re.sub(r'[\s.-]+', '', value.upper()).removeprefix('ES')
    return number if _COMPANY_NUMBER.fullmatch(number) else None


class RegisterTable(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []
        self.row = None
        self.cell = None

    def handle_starttag(self, tag, attrs):
        if tag == 'tr':
            self.row = []
        elif tag in ('td', 'th') and self.row is not None:
            self.cell = []

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag in ('td', 'th') and self.cell is not None:
            self.row.append(' '.join(''.join(self.cell).split()))
            self.cell = None
        elif tag == 'tr' and self.row is not None:
            self.rows.append(self.row)
            self.row = None


def cnmc_companies(source):
    table = RegisterTable()
    table.feed(source.read_text(encoding='utf-8-sig'))
    name_fields = ('Nombre empresa', 'Razón Social')
    heading_index = next((index for index, row in enumerate(table.rows)
                          if 'NIF empresa' in row and any(field in row for field in name_fields)), None)
    if heading_index is None:
        raise ValueError(f'Could not identify the CNMC company columns in {source.name}.')
    heading = table.rows[heading_index]
    name_col = next(heading.index(field) for field in name_fields if field in heading)
    id_col = heading.index('NIF empresa')
    for row in table.rows[heading_index + 1:]:
        if len(row) == len(heading) and row[name_col] and (number := company_number(row[id_col])):
            yield number, row[name_col]


def energy_companies(sources):
    names = defaultdict(set)
    roles = defaultdict(set)
    for source, role in zip(sources, ('Electricity suppliers', 'Natural gas suppliers', 'Energy networks', 'Energy networks'), strict=True):
        records = list(cnmc_companies(source))
        if not records:
            raise ValueError(f'No energy companies found in {source.name}.')
        for number, name in records:
            names[number].add(name)
            roles[number].add(role)
    for number, labels in names.items():
        assigned = roles[number]
        category = next(iter(assigned)) if len(assigned) == 1 else 'Electricity & gas'
        yield from ((name, category) for name in sorted(labels))


def telecom_category(activities):
    retail = set()
    if any('ACCESO A INTERNET' in value for value in activities):
        retail.add('Internet & fiber')
    if any(value.startswith(('OPERADOR MÓVIL VIRTUAL', 'SERVICIO TELEFÓNICO MÓVIL', 'REVENTA DEL SERVICIO TELEFÓNICO MÓVIL'))
           for value in activities):
        retail.add('Mobile providers')
    if any(value.startswith(('REVENTA DEL SERVICIO TELEFÓNICO FIJO', 'SERVICIO TELEFÓNICO FIJO',
                             'SERVICIO TELEFÓNICO SOBRE', 'SERVICIOS VOCALES', 'REVENTA DEL SERVICIO VOCAL'))
           for value in activities):
        retail.add('Phone & internet')
    if len(retail) > 1:
        return 'Phone & internet'
    if retail:
        return next(iter(retail))
    if any(value.startswith(('RED ', 'TRANSPORTE DE ', 'TRANSMISIÓN DE DATOS', 'SERVICIO PORTADOR'))
           for value in activities):
        return 'Telecom networks'
    return 'Phone & internet'


def telecom_companies(source):
    names = defaultdict(set)
    activities = defaultdict(set)
    with zipfile.ZipFile(source) as archive, archive.open('rosce.csv') as raw:
        with io.TextIOWrapper(raw, encoding='utf-16-le', newline='') as stream:
            table = csv.reader(stream, delimiter=';')
            header = [value.lstrip('\ufeff') for value in next(table)]
            if header[:2] != ['Nombre', 'Nif'] or header[-3] != 'Actividad':
                raise ValueError('Unexpected columns in the CNMC telecom register.')
            for row in table:
                # The export occasionally includes unquoted semicolons in the address columns.
                if len(row) >= len(header) and row[0].strip() and (number := company_number(row[1])):
                    names[number].add(row[0].strip())
                    activities[number].add(row[-3].strip().upper())
    if not names:
        raise ValueError('No companies found in the CNMC telecom register.')
    for number, labels in names.items():
        category = telecom_category(activities[number])
        yield from ((name, category) for name in sorted(labels))


def property_companies(source):
    with source.open(encoding='utf-8-sig', newline='') as stream:
        entries = csv.DictReader(stream, delimiter=';')
        if not {'NOMBRE TITULAR', 'CIF/NIF/NIE'}.issubset(entries.fieldnames or []):
            raise ValueError('Unexpected columns in the Madrid property register.')
        for row in entries:
            if row['NOMBRE TITULAR'] and company_number(row['CIF/NIF/NIE'] or ''):
                yield row['NOMBRE TITULAR'], 'Real estate agencies'


def domain_companies(source):
    pages = sorted(source.glob('red-es-registrars-*.html'))
    if not pages:
        raise ValueError('No Red.es registrar pages found.')
    heading = re.compile(r'<span class="drpl-dominios-agents agent-title">\s*([^<]+?)\s*</span>')
    for page in pages:
        content = page.read_text(encoding='utf-8-sig')
        names = heading.findall(content)
        if not names:
            raise ValueError(f'No accredited registrar names found in {page.name}.')
        yield from ((unescape(name.strip()), 'Hosting & domains') for name in names)
