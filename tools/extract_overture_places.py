"""Export Spanish place names and categories using the Overture Places STAC catalogue."""

import argparse
from pathlib import Path

import duckdb

from build_merchant_directory import PLACE_CONFIDENCE, PROPERTY_TYPES

SPAIN = ((-10, 4.5, 35, 44), (-19, -13, 27, 30))


def main(release, output, extension_dir, confidence):
    with duckdb.connect() as connection:
        if extension_dir:
            extension_dir.mkdir(parents=True, exist_ok=True)
            connection.execute('SET extension_directory = ?', [extension_dir.resolve().as_posix()])
        connection.execute('INSTALL httpfs')
        connection.execute('LOAD httpfs')
        catalogue = f'https://stac.overturemaps.org/{release}/collections.parquet'
        intersect = ' OR '.join('(bbox.xmax >= ? AND bbox.xmin <= ? AND bbox.ymax >= ? AND bbox.ymin <= ?)' for _ in SPAIN)
        coordinates = [value for area in SPAIN for value in area]
        files = connection.execute(
            f"SELECT assets.aws.href FROM read_parquet(?) WHERE collection = 'place' AND ({intersect})",
            [catalogue, *coordinates],
        ).fetchall()
        if not files:
            raise ValueError(f'No Overture Places files found for Spain in {release}.')

        bounded = ' OR '.join('(bbox.xmin BETWEEN ? AND ? AND bbox.ymin BETWEEN ? AND ?)' for _ in SPAIN)
        property_types = ', '.join('?' for _ in PROPERTY_TYPES)
        extract = connection.sql(
            f"""
            SELECT names.primary AS name, taxonomy.primary AS category, basic_category, confidence
            FROM read_parquet(?)
            WHERE ({bounded})
              AND list_contains(list_transform(addresses, lambda address: address.country), 'ES')
              AND names.primary IS NOT NULL
              AND COALESCE(operating_status, '') NOT IN ('closed', 'permanently_closed')
              AND (confidence >= ? OR (confidence >= 0.85 AND taxonomy.primary IN ({property_types})))
            """,
            params=[[filename for (filename,) in files], *coordinates, confidence, *sorted(PROPERTY_TYPES)],
        )
        extract.write_csv(str(output))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('release')
    parser.add_argument('output', type=Path)
    parser.add_argument('--extension-dir', type=Path)
    parser.add_argument('--confidence', type=float, default=PLACE_CONFIDENCE)
    args = parser.parse_args()
    main(args.release, args.output, args.extension_dir, args.confidence)
