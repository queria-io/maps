{# Round extents to 4 decimal places (about 10 m) #}

select
    code,
    round(west, 4) as west,
    round(south, 4) as south,
    round(east, 4) as east,
    round(north, 4) as north
from {{ ref('raw_extents') }}
