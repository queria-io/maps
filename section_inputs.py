"""Index the current DuckLake files without scanning the source geometries."""

from collections.abc import Callable

import duckdb

# A missing code column means every section depends on the whole table.
SOURCES = {
    "parcel": (
        ("geocoder_coverage", "address", "parcel_coverages", "city_code"),
        ("geospatial", "cadastral_maps", "parcels", "city_code"),
        ("estimated_parcels", "cadastral_maps", "parcels", "city_code"),
        ("geocoder", "address", "parcels", "local_government_code"),
        ("municipal_chiban", "ods", "parcel_numbers", "全国地方公共団体コード"),
    ),
    "building": (("overturemaps", "buildings", "building", None),),
}


def _inline_changes(con: duckdb.DuckDBPyConnection, meta: str, table_id: int) -> list:
    # Small inserts and deletes can live entirely in the catalog. Hash their
    # rows even if their originating snapshots are no longer retained.
    versions = con.execute(f"""
        SELECT schema_version::BIGINT FROM {meta}inlined_data_tables WHERE table_id = ? ORDER BY 1
    """, [table_id]).fetchall()
    rows = []
    for (version,) in versions:
        rows.extend(con.sql(f"""
            SELECT sha256(to_json(t)) FROM {meta}inlined_data_{table_id}_{version} t ORDER BY 1
        """).fetchall())
    # DuckLake creates this table on the first inlined delete.
    try:
        rows.extend(con.sql(f"""
            SELECT sha256(to_json(t)) FROM {meta}inlined_delete_{table_id} t ORDER BY 1
        """).fetchall())
    except duckdb.CatalogException as exc:
        if f"ducklake_inlined_delete_{table_id} does not exist" not in str(exc):
            raise
    return rows


def _table_index(con: duckdb.DuckDBPyConnection, dataset: str, schema: str, table: str, code: str | None):
    # ducklake_list_files omits column statistics. Read the same attached metadata
    # catalog as the scan, limiting both files and columns to the current snapshot.
    meta = f"__ducklake_metadata_{dataset}.main.ducklake_"
    (table_id, uuid, data_path, schema_path, table_path), = con.execute(f"""
        SELECT t.table_id::BIGINT, t.table_uuid::VARCHAR, (SELECT value FROM {meta}metadata WHERE key = 'data_path'),
               s.path, t.path
        FROM {meta}table t JOIN {meta}schema s USING (schema_id)
        WHERE s.schema_name = ? AND t.table_name = ?
          AND s.end_snapshot IS NULL AND t.end_snapshot IS NULL
    """, [schema, table]).fetchall()
    columns = con.execute(f"""
        SELECT column_id, column_name, column_type, begin_snapshot, initial_default
        FROM {meta}column WHERE table_id = ? AND end_snapshot IS NULL ORDER BY column_id
    """, [table_id]).fetchall()
    code_id = next((i for i, name, kind, *_ in columns if name == code and kind == "varchar"), None)
    files = con.execute(f"""
        SELECT left(s.min_value, 5), left(s.max_value, 5),
               d.path, d.file_size_bytes, d.begin_snapshot,
               x.path, x.file_size_bytes, x.begin_snapshot
        FROM {meta}data_file d
        LEFT JOIN {meta}file_column_stats s
          ON s.table_id = d.table_id AND s.data_file_id = d.data_file_id AND s.column_id = ?
        LEFT JOIN {meta}delete_file x
          ON x.table_id = d.table_id AND x.data_file_id = d.data_file_id AND x.end_snapshot IS NULL
        WHERE d.table_id = ? AND d.end_snapshot IS NULL
        ORDER BY d.path, x.path
    """, [code_id, table_id]).fetchall()

    inline = _inline_changes(con, meta, table_id)

    def select(codes: tuple[str, ...]):
        # The first five digits of local_government_code are the municipality code.
        # Include unbounded files for every section.
        selected = [
            row for row in files
            if not row[0] or not row[1] or any(row[0] <= code <= row[1] for code in codes)
        ]
        return uuid, data_path, schema_path, table_path, columns, inline, selected

    return select


def source_index(con: duckdb.DuckDBPyConnection, name: str) -> Callable[[tuple[str, ...]], dict]:
    """Read source metadata once and return a selector for each section's inputs."""
    tables = {
        f"{dataset}.{schema}.{table}": _table_index(con, dataset, schema, table, code)
        for dataset, schema, table, code in SOURCES[name]
    }
    return lambda codes: {table: select(codes) for table, select in tables.items()}


def table_files(con: duckdb.DuckDBPyConnection, name: str):
    """List the current files, schema and inlined changes of a whole table, as <dataset>.<schema>.<table>."""
    return _table_index(con, *name.split("."), None)(())
