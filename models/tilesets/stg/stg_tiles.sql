{# Type the tileset file records #}

select
    name,
    part,
    sha256,
    bytes,
    cast(source_date as date) as source_date,
    source_urls
from {{ ref('raw_tiles') }}
