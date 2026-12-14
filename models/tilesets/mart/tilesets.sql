{# Map tilesets (PMTiles). One row per archive; the file is an asset #}

select
    name,
    part,
    sha256,
    bytes,
    'application/vnd.pmtiles' as media_type,
    source_date,
    source_urls
from {{ ref('stg_tiles') }}
order by name, part
