{# Records of section archives (data/tile_sections.jsonl, written by main.py) #}

select *
from read_json(
    'data/tile_sections.jsonl',
    format = 'newline_delimited',
    columns = {name: 'varchar', section: 'varchar', sha256: 'varchar', bytes: 'bigint', input_digest: 'varchar'}
)
