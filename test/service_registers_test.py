import tempfile
import unittest
import zipfile
from pathlib import Path
from sys import path

path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from build_merchant_directory import association_names, locality_names, named_property_service, normalized, service_name, settlement_names
from service_registers import company_number, domain_companies, energy_companies, property_companies, telecom_companies


class RegisterTests(unittest.TestCase):
    def setUp(self):
        context = tempfile.TemporaryDirectory()
        self.addCleanup(context.cleanup)
        self.folder = Path(context.name)

    def fixture(self, name, text, encoding='utf-8'):
        source = self.folder / name
        source.write_text(text, encoding=encoding)
        return source

    def test_municipalities_read_all_provinces_and_normalize_alternative_names(self):
        source = self.folder / 'municipalities.xlsx'
        with zipfile.ZipFile(source, 'w') as workbook:
            workbook.writestr('xl/sharedStrings.xml', '<sst><si><t>NOMBRE</t></si><si><t>Agurain/Salvatierra</t></si>'
                              "<si><t>Hospitalet de Llobregat, L'</t></si></sst>")
            workbook.writestr('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row><c r="D3" t="s"><v>0</v></c>'
                              '<c r="D4" t="s"><v>1</v></c></row></sheetData></worksheet>')
            workbook.writestr('xl/worksheets/sheet8.xml', '<worksheet><sheetData><row><c r="D4" t="s"><v>2</v></c>'
                              '</row></sheetData></worksheet>')
        self.assertEqual(locality_names(source), {'agurain', 'salvatierra', 'hospitalet de llobregat', 'l hospitalet de llobregat'})

    def test_company_identifiers_are_used_only_to_join_corporate_rows(self):
        self.assertEqual(company_number('ES B-12345678'), 'B12345678')
        self.assertIsNone(company_number('12345678Z'))
        self.assertIsNone(company_number('X1234567Z'))
        self.assertIsNone(company_number('not registered'))

    def test_energy_registers_merge_dual_roles_and_keep_networks_separate(self):
        def table(filename, heading, records):
            rows = ''.join(f'<tr><td>{name}</td><td>{number}</td><td>{status}</td></tr>' for name, number, status in records)
            return self.fixture(filename, f'<table><tr><th>{heading}</th><th>NIF empresa</th><th>Estado</th></tr>{rows}</table>')

        electricity = table('electricity.html', 'Nombre empresa', [
            ('Test Energía &amp; Luz', 'B12345678', ''), ('Luz del Testigo', 'A22345678', ''),
            ('Individual Name', '12345678Z', ''),
        ])
        gas = table('gas.html', 'Razón Social', [
            ('Test Energía', 'ESB-12345678', ''), ('Testigo Gas', 'B32345678', 'Baja'),
        ])
        electric_network = table('electric_network.html', 'Nombre empresa', [('Test Xarxa', 'B42345678', '')])
        gas_network = table('gas_network.html', 'Nombre empresa', [('Test Xarxa', 'B42345678', '')])
        self.assertEqual(dict(energy_companies([electricity, gas, electric_network, gas_network])), {
            'Test Energía & Luz': 'Electricity & gas', 'Test Energía': 'Electricity & gas',
            'Luz del Testigo': 'Electricity suppliers', 'Testigo Gas': 'Natural gas suppliers',
            'Test Xarxa': 'Energy networks',
        })

    def test_telecom_zip_handles_duplicate_and_extra_address_columns(self):
        header = 'Nombre;Nif;Domicilio social;Domicilio de notificación;Fecha de notificación inicial;Actividad;Ámbito;Fecha resolución'
        rows = [
            'Test Fibra;B12345678;domicilio;extra;notificaciones;2024-01-01;TRANSMISIÓN DE DATOS - PROVEEDOR DE ACCESO A INTERNET;ES;2024-01-02',
            'Test Mixto;B22345678;domicilio;notificaciones;2024-01-01;TRANSMISIÓN DE DATOS - PROVEEDOR DE ACCESO A INTERNET;ES;2024-01-02',
            'Test Mixto;B22345678;domicilio;notificaciones;2024-01-01;OPERADOR MÓVIL VIRTUAL - COMPLETO;ES;2024-01-02',
            'Test Mòbil;B32345678;domicilio;notificaciones;2024-01-01;SERVICIO TELEFÓNICO MÓVIL - GSM;ES;2024-01-02',
            'Test Xarxa;B42345678;domicilio;notificaciones;2024-01-01;RED DE FIBRA OSCURA;ES;2024-01-02',
            'Individual Name;X1234567Z;domicilio;notificaciones;2024-01-01;RED DE FIBRA OSCURA;ES;2024-01-02',
        ]
        archive = self.folder / 'registry.zip'
        with zipfile.ZipFile(archive, 'w') as bundle:
            bundle.writestr('rosce.csv', '\n'.join([header, *rows]).encode('utf-16-le'))
        self.assertEqual(dict(telecom_companies(archive)), {
            'Test Fibra': 'Internet & fiber', 'Test Mixto': 'Phone & internet',
            'Test Mòbil': 'Mobile providers', 'Test Xarxa': 'Telecom networks',
        })

    def test_property_register_excludes_individual_names_and_identifiers(self):
        data = self.fixture('rain.csv', 'NUMERO REGISTRO RAIN;NOMBRE TITULAR;CIF/NIF/NIE\n8;Finca Testigo;B12345678\n9;Individual Name;12345678Z\n')
        self.assertEqual(list(property_companies(data)), [('Finca Testigo', 'Real state')])

    def test_population_register_extracts_names_without_codes_or_population_data(self):
        source = self.folder / 'settlements.zip'
        records = [
            ('08001000100', 'COLÒNIA GÜELL'),
            ('08001000101', 'HOSPITALET DE LLOBREGAT, L’'),
            ('08001000102', 'AGURAIN/SALVATIERRA'),
            ('08001000199', '*DISEMINADO* COLÒNIA GÜELL'),
        ]
        with zipfile.ZipFile(source, 'w') as archive:
            data = ''.join(f'{code}{name:72}{401:7}{203:7}{198:7}\r\n' for code, name in records)
            archive.writestr('Nomdef2025_sex.txt', data.encode('utf-8-sig'))
        self.assertEqual(settlement_names(source), {
            'colonia guell', 'hospitalet de llobregat', 'l hospitalet de llobregat', 'agurain', 'salvatierra',
        })

    def test_association_register_keeps_registered_legal_names_and_language_variants(self):
        source = self.fixture('associations.csv',
                              'nom_entitat,tipus_entitat,estat\n'
                              'Associació Llavor / Asociación Semilla,Associació,Inscrita\n'
                              'Fundació Mar Blava,Fundació,Inscrita\n'
                              'Associació Antiga,Associació,Inactiva\n'
                              'Club Mar Blava,Associació,Inscrita\n'
                              'Fundació Sense Categoria,Col·legi professional,Inscrita\n')
        self.assertEqual(list(association_names(source)),
                         ['associacio llavor', 'asociacion semilla', 'fundacio mar blava'])

    def test_property_names_must_corroborate_lower_confidence_metadata(self):
        self.assertEqual(named_property_service(normalized('Esclat Immobiliaris'), 'real_estate_agent', .87), 'Real state')
        self.assertEqual(named_property_service('administracio de finques comprovada', 'real_estate_service', .85), 'Property management')
        self.assertIsNone(named_property_service('empresa sense nom', 'real_estate_service', .87))
        self.assertIsNone(named_property_service('immobiliaria sol', 'real_estate_agent', .84))
        self.assertIsNone(named_property_service('immobiliaria sol', 'hotel', .99))

    def test_legal_company_suffixes_and_generic_service_names(self):
        self.assertEqual(service_name(normalized('Testigo Energia S.A. Extinguida')), 'testigo energia')
        self.assertEqual(service_name(normalized('Finca Testigo S.L. Unipersonal')), 'finca testigo')
        self.assertIsNone(service_name('inmobiliarias fincas s l u'))
        self.assertIsNone(service_name('telecomunicaciones espana'))

    def test_registrar_pages_emit_titles_only(self):
        self.fixture('red-es-registrars-0.html',
                     '<span class="drpl-dominios-agents agent-title"> Test &amp; Domain </span><span>contact@example.test</span>')
        self.assertEqual(list(domain_companies(self.folder)), [('Test & Domain', 'Hosting & domains')])


if __name__ == '__main__':
    unittest.main()
