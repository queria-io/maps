{# Extents of prefectures and municipalities. Used to set the map view from an area code #}

select code, west, south, east, north
from {{ ref('stg_extents') }}
order by code
