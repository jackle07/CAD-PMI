// Zip files in the browser, without a library.
// Counts the bytes that pass, so that the progress bar can move.
const counter = (onBytes) => new TransformStream({ transform(chunk, c) { onBytes(chunk.byteLength); c.enqueue(chunk); } });
export const through = (blob, coder, onBytes = () => {}) => new Response(blob.stream().pipeThrough(counter(onBytes)).pipeThrough(coder)).blob();

// Reads the list of a zip file: name -> { size, open(onBytes) }. say: what to tell when it is broken or no zip at all.
export async function unzip(file, say, charset = 'utf-8') {
  const tail = new DataView(await file.slice(Math.max(0, file.size - 65557)).arrayBuffer());
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error((await file.slice(0, 2).text()) === 'PK' ? say.damaged : say.other);
  const listAt = tail.getUint32(e + 16, true);
  const dir = await file.slice(listAt, listAt + tail.getUint32(e + 12, true)).arrayBuffer();
  const v = new DataView(dir);
  const out = new Map();
  for (let p = 0; p + 46 <= v.byteLength && v.getUint32(p, true) === 0x02014b50;) {
    const [method, crc, packedSize, size] = [v.getUint16(p + 10, true), v.getUint32(p + 16, true), v.getUint32(p + 20, true), v.getUint32(p + 24, true)];
    const [n, x, c, head] = [v.getUint16(p + 28, true), v.getUint16(p + 30, true), v.getUint16(p + 32, true), v.getUint32(p + 42, true)];
    out.set(new TextDecoder(v.getUint16(p + 8, true) & 0x800 ? 'utf-8' : charset).decode(new Uint8Array(dir, p + 46, n)), {
      size,
      async open(onBytes) {
        const h = new DataView(await file.slice(head, head + 30).arrayBuffer());
        const start = head + 30 + h.getUint16(26, true) + h.getUint16(28, true);
        const data = file.slice(start, start + packedSize);
        if (method === 0) { onBytes?.(size); return data; }
        // Read back as gzip, because the browser then checks the checksum too.
        const gz = new Blob([new Uint8Array([31, 139, 8, 0, 0, 0, 0, 0, 0, 255]), data, new Uint32Array([crc, size])]);
        return through(gz, new DecompressionStream('gzip'), (k) => onBytes?.((k * size) / Math.max(1, gz.size)));
      },
    });
    p += 46 + n + x + c;
  }
  return out;
}
