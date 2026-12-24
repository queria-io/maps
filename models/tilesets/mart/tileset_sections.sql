{# PMTiles assets containing the tiles within each zoom-8 section #}

select name, section, sha256, bytes, input_digest
from {{ ref('stg_tile_sections') }}
order by name, section
