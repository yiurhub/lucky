/** Parse ICO file header and list entries. */
import { readFile } from "node:fs/promises";

const buf = await readFile("public/favicon.ico");
console.log("Size:", buf.length, "bytes");

// ICO header: 6 bytes
const reserved = buf.readUInt16LE(0);
const type = buf.readUInt16LE(2); // 1 = ICO, 2 = CUR
const count = buf.readUInt16LE(4);

console.log("Reserved:", reserved, "Type:", type, "Count:", count);

// Each entry: 16 bytes
for (let i = 0; i < count; i++) {
  const off = 6 + i * 16;
  const width = buf[off];
  const height = buf[off + 1];
  const colors = buf[off + 2];
  const reserved2 = buf[off + 3];
  const planes = buf.readUInt16LE(off + 4);
  const bitCount = buf.readUInt16LE(off + 6);
  const size = buf.readUInt32LE(off + 8);
  const offset = buf.readUInt32LE(off + 12);

  console.log(
    `Entry ${i}: ${width}x${height}, ${bitCount}bit, size=${size}, offset=${offset}`,
  );

  // Check if first bytes look like PNG
  const magic = buf.slice(offset, offset + 8).toString("hex");
  console.log(`  Magic bytes: ${magic}`);
  if (magic.startsWith("89504e47")) {
    console.log("  -> PNG format!");
  } else {
    console.log("  -> BMP (DIB) format");
  }
}
