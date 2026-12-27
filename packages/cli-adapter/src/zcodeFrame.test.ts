import { expect, it } from 'vitest';
import { ZcodeFrame } from './zcodeFrame';

const part = {
  logicalFrameId: 'id', fragmentCount: 2, logicalBytes: 17,
  checksum: { algorithm: 'crc32', value: '47a8238e' },
};
const first = { ...part, fragmentIndex: 0, dataBase64: 'eyJ0ZXh0Ijoi5A==' };
const last = { ...part, fragmentIndex: 1, dataBase64: 'vaDlpb0ifQ==' };

it('decodes UTF-8 only after validating the complete frame', () => {
  const reader = new ZcodeFrame();
  expect(reader.append(first)).toBeUndefined();
  expect(reader.append(last)).toEqual({ text: '你好' });
});

it('rejects out-of-order, oversized and damaged frames', () => {
  expect(() => new ZcodeFrame().append(last)).toThrow();
  expect(() => new ZcodeFrame().append({ ...first, logicalBytes: 2 ** 30 })).toThrow();
  const reader = new ZcodeFrame();
  reader.append(first);
  expect(() => reader.append({ ...last, dataBase64: 'YQ==' })).toThrow();
});
