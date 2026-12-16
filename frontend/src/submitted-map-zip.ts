// ZIP32, UTF-8, store only. Bound the working set before creating the download.
const utf8 = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let n = index;
  for (let j = 0; j < 8; j++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});

export class MapArchive {
  private files: BlobPart[] = [];
  private directory: BlobPart[] = [];
  private offset = 0;
  private directorySize = 0;
  private count = 0;

  async add(path: string, data: Blob) {
    const name = utf8.encode(path);
    if (
      this.count >= 65534 ||
      this.offset + data.size + this.directorySize + 76 + name.length * 2 >
        256 * 1024 * 1024
    ) {
      throw new Error(
        "一括保存の上限を超えました。参加者ごとに画像を保存してください。",
      );
    }
    let crc = 0xffffffff;
    for (const byte of new Uint8Array(await data.arrayBuffer())) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
    }
    // Local file header. Fixed DOS date (1980-01-01); submission time is in the manifest.
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 0x0800, true);
    header.setUint16(12, 33, true);
    header.setUint32(14, ~crc, true);
    header.setUint32(18, data.size, true);
    header.setUint32(22, data.size, true);
    header.setUint16(26, name.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer).set(new Uint8Array(header.buffer, 4), 6);
    central.setUint32(42, this.offset, true);

    this.files.push(header, name, data);
    this.directory.push(central, name);
    this.offset += 30 + name.length + data.size;
    this.directorySize += 46 + name.length;
    this.count++;
  }

  finish() {
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count, true);
    end.setUint16(10, this.count, true);
    end.setUint32(12, this.directorySize, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.files, ...this.directory, end], {
      type: "application/zip",
    });
  }
}
