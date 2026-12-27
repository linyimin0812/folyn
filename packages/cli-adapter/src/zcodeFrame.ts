// ZCode V4 transports large logical frames in ordered base64 fragments.
// CRC-32 is calculated over the original UTF-8 bytes, before parsing JSON.
interface Fragment {
  logicalFrameId: string;
  fragmentIndex: number;
  fragmentCount: number;
  logicalBytes: number;
  checksum: { algorithm: string; value: string };
  dataBase64: string;
}

const table = Uint32Array.from({ length: 256 }, (_, i) => {
  let crc = i;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc;
});

export class ZcodeFrame {
  private current?: { first: Fragment; bytes: Uint8Array; offset: number; index: number };

  clear() { this.current = undefined; }

  append(part: Fragment): unknown {
    const { logicalBytes, fragmentCount, fragmentIndex } = part;
    if (!Number.isSafeInteger(logicalBytes) || logicalBytes < 1 || logicalBytes > 16 * 1024 * 1024 ||
        !Number.isSafeInteger(fragmentCount) || fragmentCount < 1 || fragmentCount > 1024 ||
        part.checksum.algorithm !== 'crc32') throw new Error('Invalid ZCode frame size or checksum');
    const state = this.current ??= { first: part, bytes: new Uint8Array(logicalBytes), offset: 0, index: 0 };
    if (part.logicalFrameId !== state.first.logicalFrameId || fragmentIndex !== state.index ||
        logicalBytes !== state.bytes.length || fragmentCount !== state.first.fragmentCount ||
        part.checksum.value !== state.first.checksum.value) throw new Error('Out-of-order ZCode frame');
    const data = atob(part.dataBase64);
    if (state.offset + data.length > logicalBytes) throw new Error('Oversized ZCode frame');
    for (let i = 0; i < data.length; i++) state.bytes[state.offset++] = data.charCodeAt(i);
    if (++state.index < fragmentCount) return;
    this.clear();
    let crc = 0xffffffff;
    for (const byte of state.bytes) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
    if (state.offset !== logicalBytes || (~crc >>> 0).toString(16).padStart(8, '0') !== part.checksum.value) {
      throw new Error('Corrupt ZCode frame');
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(state.bytes));
  }
}
