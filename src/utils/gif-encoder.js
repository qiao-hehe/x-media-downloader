/**
 * 轻量级纯 JavaScript GIF89a 离线编码器（零外部依赖）
 * - 使用 Median Cut（中位切分）为每帧生成自适应 256 色本地调色板
 * - 使用标准可变字长 LZW 压缩算法（含 12-bit 满表自动 Reset）
 * - 支持 Netscape 2.0 无限循环扩展与每帧精确延迟（单位：10ms）
 */
(function initXMediaGifEncoder(globalScope) {
  'use strict';

  /**
   * 对 RGBA 像素数组执行快速中位切分，生成最多 256 色调色板（长度 256 * 3）
   * @param {Uint8ClampedArray|Uint8Array} rgba - 原始 RGBA 像素数据
   * @returns {Uint8Array} RGB 调色板字节数组（768 字节）
   */
  function buildMedianCutPalette(rgba) {
    const pixelCount = rgba.length >>> 2;
    // 对大尺寸帧做等距采样，兼顾色彩准确度与编码速度
    const step = Math.max(1, Math.floor(pixelCount / 16384));
    const samples = [];

    for (let i = 0; i < pixelCount; i += step) {
      const offset = i << 2;
      samples.push([rgba[offset], rgba[offset + 1], rgba[offset + 2]]);
    }

    if (samples.length === 0) {
      return new Uint8Array(256 * 3);
    }

    const boxes = [samples];

    while (boxes.length < 256) {
      // 寻找跨度最大的色盒进行切分
      let bestIdx = -1;
      let bestRange = -1;
      let bestChannel = 0;

      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        if (box.length <= 1) continue;

        let minR = 255, maxR = 0;
        let minG = 255, maxG = 0;
        let minB = 255, maxB = 0;

        for (let j = 0; j < box.length; j++) {
          const c = box[j];
          if (c[0] < minR) minR = c[0];
          if (c[0] > maxR) maxR = c[0];
          if (c[1] < minG) minG = c[1];
          if (c[1] > maxG) maxG = c[1];
          if (c[2] < minB) minB = c[2];
          if (c[2] > maxB) maxB = c[2];
        }

        const rRange = maxR - minR;
        const gRange = maxG - minG;
        const bRange = maxB - minB;
        const maxRange = Math.max(rRange, gRange, bRange);

        if (maxRange > bestRange) {
          bestRange = maxRange;
          bestIdx = i;
          if (gRange >= rRange && gRange >= bRange) {
            bestChannel = 1;
          } else if (rRange >= bRange) {
            bestChannel = 0;
          } else {
            bestChannel = 2;
          }
        }
      }

      if (bestIdx === -1 || bestRange === 0) {
        break;
      }

      const targetBox = boxes[bestIdx];
      targetBox.sort((a, b) => a[bestChannel] - b[bestChannel]);
      const mid = targetBox.length >>> 1;
      boxes.splice(bestIdx, 1, targetBox.slice(0, mid), targetBox.slice(mid));
    }

    const palette = new Uint8Array(256 * 3);
    for (let i = 0; i < boxes.length && i < 256; i++) {
      const box = boxes[i];
      let sumR = 0, sumG = 0, sumB = 0;
      for (let j = 0; j < box.length; j++) {
        sumR += box[j][0];
        sumG += box[j][1];
        sumB += box[j][2];
      }
      const len = box.length || 1;
      palette[i * 3] = Math.round(sumR / len);
      palette[i * 3 + 1] = Math.round(sumG / len);
      palette[i * 3 + 2] = Math.round(sumB / len);
    }

    return palette;
  }

  /**
   * 将 RGBA 像素映射到调色板索引（利用 5-5-5 位量化缓存加速查表）
   * @param {Uint8ClampedArray|Uint8Array} rgba - 像素数据
   * @param {Uint8Array} palette - 256 色调色板（768 字节）
   * @returns {Uint8Array} 像素索引数组
   */
  function mapPixelsToPalette(rgba, palette) {
    const pixelCount = rgba.length >>> 2;
    const indices = new Uint8Array(pixelCount);
    // 32768 项 5-bit RGB 缓存（-1 表示未命中）
    const cache = new Int16Array(32768);
    cache.fill(-1);

    for (let i = 0; i < pixelCount; i++) {
      const offset = i << 2;
      const r = rgba[offset];
      const g = rgba[offset + 1];
      const b = rgba[offset + 2];

      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let bestIndex = cache[key];

      if (bestIndex === -1) {
        let minDist = Infinity;
        bestIndex = 0;
        for (let p = 0; p < 256; p++) {
          const po = p * 3;
          const dr = r - palette[po];
          const dg = g - palette[po + 1];
          const db = b - palette[po + 2];
          // 感知加权欧氏距离
          const dist = dr * dr * 2 + dg * dg * 4 + db * db * 3;
          if (dist < minDist) {
            minDist = dist;
            bestIndex = p;
            if (dist === 0) break;
          }
        }
        cache[key] = bestIndex;
      }

      indices[i] = bestIndex;
    }

    return indices;
  }

  /**
   * GIF 标准 LZW 压缩编码器（minCodeSize = 8）
   * @param {Uint8Array} indices - 像素调色板索引数组
   * @param {number} [minCodeSize=8] - 最小码长
   * @returns {Array<number>} 包含分块长度前缀与终止块 0x00 的字节数组
   */
  function lzwEncode(indices, minCodeSize = 8) {
    const clearCode = 1 << minCodeSize;
    const eoiCode = clearCode + 1;

    const outputBlocks = [];
    let currentSubBlock = [];

    let bitBuffer = 0;
    let bitCount = 0;

    function flushSubBlock() {
      if (currentSubBlock.length > 0) {
        outputBlocks.push(currentSubBlock.length);
        for (let i = 0; i < currentSubBlock.length; i++) {
          outputBlocks.push(currentSubBlock[i]);
        }
        currentSubBlock = [];
      }
    }

    function writeCode(code, size) {
      bitBuffer |= code << bitCount;
      bitCount += size;
      while (bitCount >= 8) {
        currentSubBlock.push(bitBuffer & 0xff);
        bitBuffer >>>= 8;
        bitCount -= 8;
        if (currentSubBlock.length === 255) {
          flushSubBlock();
        }
      }
    }

    let codeSize = minCodeSize + 1;
    let nextCode = eoiCode + 1;
    // 使用紧凑整型键 (prefix << 8) | suffix 构建字典
    let dict = new Map();

    writeCode(clearCode, codeSize);

    if (indices.length > 0) {
      let prefix = indices[0];

      for (let i = 1; i < indices.length; i++) {
        const suffix = indices[i];
        const key = (prefix << 8) | suffix;
        const found = dict.get(key);

        if (found !== undefined) {
          prefix = found;
        } else {
          writeCode(prefix, codeSize);

          if (nextCode < 4096) {
            dict.set(key, nextCode);
            nextCode++;
            if (nextCode > (1 << codeSize) && codeSize < 12) {
              codeSize++;
            }
          } else {
            // 字典达到 4096 上限，发送 Clear Code 重置字典
            writeCode(clearCode, codeSize);
            dict = new Map();
            codeSize = minCodeSize + 1;
            nextCode = eoiCode + 1;
          }

          prefix = suffix;
        }
      }

      writeCode(prefix, codeSize);
    }

    writeCode(eoiCode, codeSize);

    if (bitCount > 0) {
      currentSubBlock.push(bitBuffer & 0xff);
    }
    flushSubBlock();
    // Sub-block 终止符
    outputBlocks.push(0x00);

    return outputBlocks;
  }

  /**
   * 写入 16 位小端无符号整数
   * @param {Array<number>} buf - 目标字节数组
   * @param {number} val - 整数值
   */
  function pushUint16LE(buf, val) {
    buf.push(val & 0xff, (val >> 8) & 0xff);
  }

  /**
   * GIF89a 多帧编码器类
   */
  class GifEncoder {
    /**
     * @param {number} width - 画布宽度
     * @param {number} height - 画布高度
     * @param {object} [options] - 配置选项
     * @param {number} [options.repeat=0] - 循环次数（0 表示无限循环）
     */
    constructor(width, height, options = {}) {
      if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
        throw new Error('GIF 尺寸必须为正整数');
      }
      this.width = width;
      this.height = height;
      this.repeat = typeof options.repeat === 'number' ? options.repeat : 0;
      this.bytes = [];
      this.started = false;
      this.finished = false;
    }

    /**
     * 写入 GIF89a 文件头、逻辑屏幕描述符与 Netscape 循环扩展块
     */
    start() {
      if (this.started) return;
      this.started = true;

      // Header: "GIF89a"
      this.bytes.push(0x47, 0x49, 0x46, 0x38, 0x39, 0x61);

      // Logical Screen Descriptor（无全局调色板，使用每帧独立本地调色板以获得最佳画质）
      pushUint16LE(this.bytes, this.width);
      pushUint16LE(this.bytes, this.height);
      this.bytes.push(0x70); // Color Resolution = 8-bit, Global Color Table Flag = 0
      this.bytes.push(0x00); // Background Color Index
      this.bytes.push(0x00); // Pixel Aspect Ratio

      // Netscape 2.0 Application Extension（控制循环播放）
      if (this.repeat >= 0) {
        this.bytes.push(
          0x21, 0xff, 0x0b,
          // "NETSCAPE2.0"
          0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
          0x03, 0x01
        );
        pushUint16LE(this.bytes, this.repeat);
        this.bytes.push(0x00);
      }
    }

    /**
     * 添加一帧 RGBA 图像
     * @param {Uint8ClampedArray|Uint8Array} rgba - 长度应为 width * height * 4
     * @param {number} [delayMs=66] - 帧延迟（毫秒）
     */
    addFrame(rgba, delayMs = 66) {
      if (!this.started) {
        this.start();
      }
      if (this.finished) {
        throw new Error('GIF 编码已结束，无法继续添加帧');
      }
      const expectedLength = this.width * this.height * 4;
      if (!rgba || rgba.length !== expectedLength) {
        throw new Error(`帧像素长度不匹配：期望 ${expectedLength}，实际 ${rgba ? rgba.length : 0}`);
      }

      const delayCentiseconds = Math.max(2, Math.round(delayMs / 10));

      // Graphic Control Extension
      this.bytes.push(
        0x21, 0xf9, 0x04,
        0x04 // Disposal Method = 1 (Do not dispose), no transparency
      );
      pushUint16LE(this.bytes, delayCentiseconds);
      this.bytes.push(0x00, 0x00);

      // Image Descriptor
      this.bytes.push(0x2c);
      pushUint16LE(this.bytes, 0); // Left
      pushUint16LE(this.bytes, 0); // Top
      pushUint16LE(this.bytes, this.width);
      pushUint16LE(this.bytes, this.height);
      // Local Color Table Flag = 1, Size = 7 (2^(7+1) = 256 colors)
      this.bytes.push(0x87);

      // Local Color Table (256 * 3 bytes)
      const palette = buildMedianCutPalette(rgba);
      for (let i = 0; i < palette.length; i++) {
        this.bytes.push(palette[i]);
      }

      // Image Data: LZW Minimum Code Size = 8
      const indices = mapPixelsToPalette(rgba, palette);
      const lzwData = lzwEncode(indices, 8);
      this.bytes.push(0x08);
      for (let i = 0; i < lzwData.length; i++) {
        this.bytes.push(lzwData[i]);
      }
    }

    /**
     * 结束编码并返回完整 GIF 二进制数据
     * @returns {Uint8Array} 完整 GIF89a 文件字节流
     */
    finish() {
      if (!this.started) {
        this.start();
      }
      if (!this.finished) {
        this.bytes.push(0x3b); // GIF Trailer
        this.finished = true;
      }
      return new Uint8Array(this.bytes);
    }
  }

  const exported = {
    GifEncoder,
    buildMedianCutPalette,
    lzwEncode
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (globalScope) {
    globalScope.XMediaGifEncoder = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
