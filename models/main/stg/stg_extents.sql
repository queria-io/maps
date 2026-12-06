{# 範囲を小数 4 桁 (約 10m) に丸める #}

select
    code,
    round(west, 4) as west,
    round(south, 4) as south,
    round(east, 4) as east,
    round(north, 4) as north
from {{ ref('raw_extents') }}
