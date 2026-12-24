{# Records of section archives #}

select name, section, sha256, bytes, input_digest
from {{ ref('raw_tile_sections') }}
