{# タイルセットのファイルの記録 (data/tiles.jsonl、main.py が書く)。書いたままの形 #}

select *
from read_json(
    'data/tiles.jsonl',
    format = 'newline_delimited',
    columns = {
        name: 'varchar', sha256: 'varchar', bytes: 'bigint', source_date: 'varchar', source_urls: 'varchar[]'
    }
)
