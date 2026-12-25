{# Type the tileset file records #}

select
    name,
    sha256,
    bytes,
    cast(source_date as date) as source_date,
    source_urls,
    input_digest
from {{ ref('raw_tiles') }}
