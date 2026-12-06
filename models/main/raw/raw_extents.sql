{# 都道府県・市区町村の範囲 (data/extents.csv、main.py が書く)。書いたままの形 #}

select *
from read_csv(
    'data/extents.csv',
    header = true,
    columns = {code: 'varchar', west: 'double', south: 'double', east: 'double', north: 'double'}
)
