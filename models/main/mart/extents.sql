{# 都道府県・市区町村の範囲。地域コードから地図の表示範囲を決めるのに使う #}

select code, west, south, east, north
from {{ ref('stg_extents') }}
order by code
