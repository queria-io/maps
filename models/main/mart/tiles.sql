{# 地図のタイルセット (PMTiles)。1 行が 1 つのタイルセットで、ファイルはアセット #}

select
    name,
    sha256,
    bytes,
    'application/vnd.pmtiles' as media_type,
    source_date,
    source_urls
from {{ ref('stg_tiles') }}
order by name
