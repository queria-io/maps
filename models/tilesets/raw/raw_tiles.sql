{# Records of tileset files (data/tiles.jsonl, written by main.py). As written #}

select *
from read_json(
    'data/tiles.jsonl',
    format = 'newline_delimited',
    columns = {
        name: 'varchar', sha256: 'varchar', bytes: 'bigint', source_date: 'varchar', source_urls: 'varchar[]',
        input_digest: 'varchar'
    }
)
