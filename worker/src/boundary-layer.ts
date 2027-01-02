/**
 * An MVT is a sequence of independent length-delimited layers. Each has its
 * own point coordinates and dictionaries. Copying the entire layer keeps all
 * geometry, IDs, attributes and the extent intact without decoding features.
 */
export function selectBoundaryLayer(tile: ArrayBuffer, name: string): ArrayBuffer {
  const bytes = new Uint8Array(tile);
  let pos = 0;
  function uint(end: number) {
    let value = 0;
    for (let shift = 0; shift <= 28 && pos < end; shift += 7) {
      const byte = bytes[pos++];
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new Error("Invalid boundary MVT varint");
  }

  // Only the outer tile and layer messages are visited. Other than the
  // uint32 extent and version, their fields are all length-delimited.
  function layerName(end: number) {
    while (pos < end) {
      const tag = uint(end);
      if (tag === 120 || tag === 40) {
        uint(end);
        continue;
      }
      if ((tag & 7) !== 2) throw new Error("Invalid boundary layer");
      const length = uint(end);
      const start = pos;
      pos += length;
      if (pos > end) throw new Error("Truncated boundary layer");
      if (tag === 10) return new TextDecoder().decode(bytes.subarray(start, pos));
    }
    throw new Error("Unnamed boundary layer");
  }

  while (pos < bytes.length) {
    const start = pos;
    if (uint(bytes.length) !== 26) throw new Error("Invalid boundary tile");
    const length = uint(bytes.length);
    const end = pos + length;
    if (end > bytes.length) throw new Error("Truncated boundary tile");
    if (layerName(end) === name) return tile.slice(start, end);
    pos = end;
  }
  return new ArrayBuffer(0);
}
