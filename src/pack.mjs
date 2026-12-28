/* Builds the add-on file (.xpi is a zip) without a zip library. Same input, same bytes. */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { crc32 } from "node:zlib";

/** @param {(manifest: object) => object} [editManifest] */
export function packExtension(dir, editManifest) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile() && !f.name.startsWith("."))
    .map(f => join(f.parentPath, f.name)).sort();
  const body = [], index = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(relative(dir, file).split(sep).join("/"));
    let data = readFileSync(file);
    if (editManifest && name.toString() === "manifest.json") data = Buffer.from(JSON.stringify(editManifest(JSON.parse(data)), null, 2));
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0); // version needed
    fields.writeUInt16LE(0x5821, 8); // date: 2024-01-01
    fields.writeUInt32LE(crc32(data), 10);
    fields.writeUInt32LE(data.length, 14);
    fields.writeUInt32LE(data.length, 18);
    fields.writeUInt16LE(name.length, 22);
    body.push(Buffer.from("PK\x03\x04"), fields, name, data);
    const extra = Buffer.alloc(14); // no comment, disk 0, plain file
    extra.writeUInt32LE(offset, 10);
    index.push(Buffer.from("PK\x01\x02"), Buffer.from([20, 0]), fields, extra, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, directory, end]);
}
