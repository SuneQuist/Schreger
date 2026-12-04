import { MAX_IMPORT_BYTES } from './types';

interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  size: number;
  crc: number;
  offset: number;
}

const MAX_ENTRIES = 4096;

function checksum(bytes: Uint8Array): number {
  let crc = 0xffffffff;

  for (const byte of bytes) {
    crc ^= byte;

    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }

  return (crc ^ 0xffffffff) >>> 0;
}

// Read only the ZIP central directory. We never extract files to disk or
// follow paths in the archive, and bound the output before inflating it.
export class ScoreArchive {
  private readonly view: DataView;
  private readonly entries = new Map<string, ZipEntry>();

  constructor(private readonly bytes: Uint8Array) {
    if (bytes.length > MAX_IMPORT_BYTES || bytes.length < 22)
      throw Error('Invalid or oversized score archive.');

    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    let footer = bytes.length - 22;
    const minimum = Math.max(0, footer - 65535);

    while (footer >= minimum) {
      if (this.u32(footer) === 0x06054b50 && footer + 22 + this.u16(footer + 20) === bytes.length)
        break;

      footer--;
    }

    if (footer < minimum || this.u16(footer + 4) || this.u16(footer + 6))
      throw Error('Expected a single-disk ZIP score archive.');

    const count = this.u16(footer + 10);
    const length = this.u32(footer + 12);
    let position = this.u32(footer + 16);
    const end = position + length;

    if (count > MAX_ENTRIES || this.u16(footer + 8) !== count || end > footer)
      throw Error('Unsupported ZIP archive directory.');

    for (let index = 0; index < count; index++) {
      if (position + 46 > end || this.u32(position) !== 0x02014b50)
        throw Error('Invalid ZIP central directory.');

      const nameLength = this.u16(position + 28);
      const extraLength = this.u16(position + 30);
      const commentLength = this.u16(position + 32);
      const next = position + 46 + nameLength + extraLength + commentLength;

      if (next > end || this.u16(position + 34))
        throw Error('Invalid ZIP entry.');

      const name = new TextDecoder().decode(bytes.subarray(position + 46, position + 46 + nameLength));
      const entry: ZipEntry = {
        name,
        flags: this.u16(position + 8),
        method: this.u16(position + 10),
        crc: this.u32(position + 16),
        compressedSize: this.u32(position + 20),
        size: this.u32(position + 24),
        offset: this.u32(position + 42)
      };

      if (this.entries.has(name))
        throw Error('Duplicate ZIP entry.');

      this.entries.set(name, entry);
      position = next;
    }
  }

  private u16(position: number): number {
    return this.view.getUint16(position, true);
  }

  private u32(position: number): number {
    return this.view.getUint32(position, true);
  }

  async read(name: string, limit: number): Promise<Uint8Array> {
    const entry = this.entries.get(name);

    if (!entry || entry.size > limit || entry.flags & 1 || ![0, 8].includes(entry.method))
      throw Error(`Missing, encrypted, oversized or unsupported ZIP entry: ${name}`);

    const position = entry.offset;

    if (position + 30 > this.bytes.length || this.u32(position) !== 0x04034b50 || this.u16(position + 8) !== entry.method)
      throw Error('Invalid ZIP local header.');

    const start = position + 30 + this.u16(position + 26) + this.u16(position + 28);
    const end = start + entry.compressedSize;

    if (end > this.bytes.length)
      throw Error('Truncated ZIP entry.');

    const compressed = this.bytes.slice(start, end);
    let output: Uint8Array;

    if (entry.method === 0) {
      output = compressed;
    } else {
      const decompressor = new DecompressionStream('deflate-raw' as CompressionFormat);
      const stream = new Blob([compressed]).stream().pipeThrough(decompressor);
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;

      try {
        while (true) {
          const result = await reader.read();

          if (result.done)
            break;

          size += result.value.byteLength;

          if (size > limit || size > entry.size)
            throw Error('ZIP entry exceeds its declared size.');

          chunks.push(result.value);
        }
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }

      output = new Uint8Array(size);
      let offset = 0;

      for (const chunk of chunks) {
        output.set(chunk, offset);
        offset += chunk.length;
      }
    }

    if (output.length !== entry.size || checksum(output) !== entry.crc)
      throw Error('ZIP entry failed its integrity check.');

    return output;
  }
}
