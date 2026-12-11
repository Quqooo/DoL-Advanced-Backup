// 图编解码测试的共用脚手架：Node 里没有 DOM 类型，这里补最小实现。
// 只实现编码/解码用到的那部分字段与构造签名，不追求与浏览器一致。

class ImageDataStub {
  constructor(source, width, height, settings) {
    if (typeof source === 'number') {
      this.width = source;
      this.height = width;
      this.data = new Uint8ClampedArray(this.width * this.height * 4);
      this.colorSpace = height?.colorSpace ?? 'srgb';
      return;
    }
    this.data = source;
    this.width = width;
    this.height = height;
    this.colorSpace = settings?.colorSpace ?? 'srgb';
  }

  get [Symbol.toStringTag]() {
    return 'ImageData';
  }
}

class DOMMatrixStub {
  constructor(values = [1, 0, 0, 1, 0, 0]) {
    const list = values.length === 6
      ? [values[0], values[1], 0, 0, values[2], values[3], 0, 0, 0, 0, 1, 0, values[4], values[5], 0, 1]
      : [...values];
    this.is2D = values.length === 6;
    [this.m11, this.m12, this.m13, this.m14] = list.slice(0, 4);
    [this.m21, this.m22, this.m23, this.m24] = list.slice(4, 8);
    [this.m31, this.m32, this.m33, this.m34] = list.slice(8, 12);
    [this.m41, this.m42, this.m43, this.m44] = list.slice(12, 16);
  }

  get a() { return this.m11; }
  get b() { return this.m12; }
  get c() { return this.m21; }
  get d() { return this.m22; }
  get e() { return this.m41; }
  get f() { return this.m42; }

  get [Symbol.toStringTag]() {
    return 'DOMMatrix';
  }
}

class DOMMatrixReadOnlyStub extends DOMMatrixStub {
  get [Symbol.toStringTag]() {
    return 'DOMMatrixReadOnly';
  }
}

class DOMPointStub {
  constructor(x = 0, y = 0, z = 0, w = 1) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
  }

  get [Symbol.toStringTag]() {
    return 'DOMPoint';
  }
}

class DOMPointReadOnlyStub extends DOMPointStub {
  get [Symbol.toStringTag]() {
    return 'DOMPointReadOnly';
  }
}

class DOMRectStub {
  constructor(x = 0, y = 0, width = 0, height = 0) {
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
  }

  get [Symbol.toStringTag]() {
    return 'DOMRect';
  }
}

class DOMRectReadOnlyStub extends DOMRectStub {
  get [Symbol.toStringTag]() {
    return 'DOMRectReadOnly';
  }
}

class DOMQuadStub {
  constructor(p1 = new DOMPointStub(), p2 = new DOMPointStub(), p3 = new DOMPointStub(), p4 = new DOMPointStub()) {
    this.p1 = p1;
    this.p2 = p2;
    this.p3 = p3;
    this.p4 = p4;
  }

  get [Symbol.toStringTag]() {
    return 'DOMQuad';
  }
}

/** 只在缺失时注册，避免覆盖真实浏览器实现 */
export function installDomStubs() {
  const stubs = {
    ImageData: ImageDataStub,
    DOMMatrix: DOMMatrixStub,
    DOMMatrixReadOnly: DOMMatrixReadOnlyStub,
    DOMPoint: DOMPointStub,
    DOMPointReadOnly: DOMPointReadOnlyStub,
    DOMRect: DOMRectStub,
    DOMRectReadOnly: DOMRectReadOnlyStub,
    DOMQuad: DOMQuadStub,
  };
  for (const [name, value] of Object.entries(stubs)) {
    if (typeof globalThis[name] === 'undefined') globalThis[name] = value;
  }
}

/** 不可无损编码的类型：只需要能被 tagOf 认出来 */
export function installUnsupportedStubs() {
  const tags = ['CryptoKey', 'FileList', 'ImageBitmap', 'FileSystemFileHandle', 'RTCCertificate', 'IDBKeyRange'];
  for (const name of tags) {
    if (typeof globalThis[name] !== 'undefined') continue;
    const cls = class {
      get [Symbol.toStringTag]() {
        return name;
      }
    };
    Object.defineProperty(cls, 'name', { value: name });
    globalThis[name] = cls;
  }
}

export { DOMQuadStub, DOMPointStub, ImageDataStub };
