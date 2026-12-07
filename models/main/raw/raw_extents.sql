{# Extents of prefectures and municipalities (data/extents.csv, written by main.py). As written #}

select *
from read_csv(
    'data/extents.csv',
    header = true,
    columns = {code: 'varchar', west: 'double', south: 'double', east: 'double', north: 'double'}
)
