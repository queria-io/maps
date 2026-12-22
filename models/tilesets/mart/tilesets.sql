{# Map tilesets. The PMTiles asset holds either tiles or the section index #}

select
    name,
    sha256,
    bytes,
    'application/vnd.pmtiles' as media_type,
    source_date,
    source_urls
from {{ ref('stg_tiles') }}
order by name
