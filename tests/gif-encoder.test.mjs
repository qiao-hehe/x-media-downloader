import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { GifEncoder, lzwEncode } = require('../src/utils/gif-encoder.js');

/**
 * 构造纯色/渐变测试帧（RGBA）
 */
function makeGradientFrame(width, height, shift) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = (x * 16 + shift) & 0xff;
      data[idx + 1] = (y * 16 + shift) & 0xff;
      data[idx + 2] = ((x + y) * 12) & 0xff;
      data[idx + 3] = 255;
    }
  }
  return data;
}

test('GifEncoder: 输出合法的 GIF89a 文件头、Netscape 循环块与 0x3B 结束符', () => {
  const width = 16;
  const height = 12;
  const encoder = new GifEncoder(width, height, { repeat: 0 });
  encoder.start();
  encoder.addFrame(makeGradientFrame(width, height, 0), 66);
  encoder.addFrame(makeGradientFrame(width, height, 80), 66);
  const bytes = encoder.finish();

  assert.ok(bytes instanceof Uint8Array);
  assert.ok(bytes.length > 1600, '两帧带本地 256 色调色板的 GIF 字节长度应大于 1600');

  // 校验文件头 "GIF89a"
  const header = Buffer.from(bytes.slice(0, 6)).toString('ascii');
  assert.equal(header, 'GIF89a');

  // 校验逻辑屏幕宽高（小端序）
  assert.equal(bytes[6] | (bytes[7] << 8), width);
  assert.equal(bytes[8] | (bytes[9] << 8), height);

  // 校验 Netscape 2.0 无限循环扩展块
  const asciiContent = Buffer.from(bytes.slice(0, 64)).toString('ascii');
  assert.ok(asciiContent.includes('NETSCAPE2.0'));

  // 校验文件尾 Trailer (0x3B)
  assert.equal(bytes[bytes.length - 1], 0x3b);
});

test('lzwEncode: 子块格式合法且以 0x00 块终止符结束', () => {
  const indices = new Uint8Array(4096);
  for (let i = 0; i < indices.length; i++) {
    indices[i] = i % 251;
  }

  const encoded = lzwEncode(indices, 8);
  assert.equal(encoded[encoded.length - 1], 0x00);

  // 遍历所有子块长度前缀，验证不会越界并精准落到末尾 0x00
  let cursor = 0;
  while (cursor < encoded.length) {
    const blockLen = encoded[cursor];
    cursor += 1;
    if (blockLen === 0) break;
    assert.ok(blockLen <= 255);
    cursor += blockLen;
  }
  assert.equal(cursor, encoded.length);
});
