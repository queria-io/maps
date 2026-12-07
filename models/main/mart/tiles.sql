{# Map tilesets (PMTiles). One row per tileset; the file is an asset #}

select
    name,
    sha256,
    bytes,
    'application/vnd.pmtiles' as media_type,
    source_date,
    source_urls
from {{ ref('stg_tiles') }}
order by name
