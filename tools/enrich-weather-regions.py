"""Add offline picker metadata. Usage: python tools/enrich-weather-regions.py cities.gz allCountries.zip admin1CodesASCII.txt output.gz"""
import gzip
import json
import sys
import zipfile
from collections import Counter
from pathlib import Path


def enrich(catalog, places, admin, output):
    if output.exists():
        raise FileExistsError(output)
    rows = [r[:6] for r in json.loads(gzip.decompress(catalog.read_bytes()))]
    by_id = {str(r[0]).encode(): r for r in rows}
    assert len(by_id) == len(rows)
    regions = dict(line.split('\t')[:2] for line in admin.read_text(encoding='utf-8').splitlines())
    with zipfile.ZipFile(places) as archive, archive.open('allCountries.txt') as f:
        for line in f:
            row = by_id.get(line.partition(b'\t')[0])
            if row is None:
                continue
            fields = line.decode('utf-8').split('\t')
            country, adm1 = fields[8], fields[10]
            region = regions.get(f'{country}.{adm1}')
            if country == row[3] and region:
                row.append(region)

    def key(r):
        return (r[1].casefold(), (r[6] if len(r)>6 else r[2]).casefold(), r[3])

    counts = Counter(key(r) for r in rows)
    resolved = sum(len(r)>6 for r in rows)
    ambiguous = 0
    for r in rows:
        if counts[key(r)] > 1:
            if len(r) == 6:
                r.append('')
            r.append(True)
            ambiguous += 1
    raw = json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode()
    output.write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))
    print(f'{resolved} verified region names; {ambiguous} rows need an ID; {len(rows)} total')


if __name__ == '__main__':
    enrich(*map(Path, sys.argv[1:]))
