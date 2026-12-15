import assert from 'node:assert/strict';
import { createPrivateKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL(
  '../../examples/mysql-device-acceptance/entry/src/main/ets/sample/DeviceReceiptSigner.ets',
  import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;

const VECTOR_PUBLIC_KEY = 'MCowBQYDK2VwAyEADb/Cqqww74MVIcezIun9Mh1lbnx3cw9Qy9vYztWx2NA=';
const VECTOR_PRIVATE_KEY = 'MC4CAQAwBQYDK2VwBCIEIPFypge0/4Q4Nj+g3rdkq1waRD/wmRetRJ4eUBT0D86S';
const VECTOR_PAYLOAD = '{"schemaVersion":1,"kind":"pooled-offset","value":"界"}';
const VECTOR_ENVELOPE = '{"schemaVersion":1,"kind":"arkdb-device-acceptance-envelope",' +
  '"payload":"{\\"schemaVersion\\":1,\\"kind\\":\\"pooled-offset\\",\\"value\\":\\"界\\"}",' +
  '"signature":{"algorithm":"Ed25519","publicKeySpkiBase64":"' + VECTOR_PUBLIC_KEY +
  '","valueBase64":"kUg0H+Cq/y8HmqnqjvzfBe0z4/IlGgloTOAs0P+y3AgU/Mm1Dj338FhORRnXx83M' +
  'wme0bU9KQfHqF6q7rcVbAw=="}}';

function loadSigner({ bufferImpl = Buffer, createSignImpl } = {}) {
  const cryptoFramework = {
    createAsyKeyGenerator: () => ({
      convertKeySync: (_, key) => ({
        priKey: createPrivateKey({ key: key.data, type: 'pkcs8', format: 'der' })
      })
    }),
    createSign: createSignImpl ?? (() => ({
      initSync(key) { this.key = key; },
      signSync({ data }) { return { data: sign(null, data, this.key) }; }
    }))
  };
  const modules = new Map([
    ['@kit.ArkTS', { buffer: bufferImpl, util: {
      Base64Helper: class { decodeSync(value) { return Buffer.from(value, 'base64'); } }
    } }],
    ['@kit.CryptoArchitectureKit', { cryptoFramework }]
  ]);
  const exports = {};
  vm.runInNewContext(compiled, { exports, require: (name) => {
    assert.ok(modules.has(name), `unexpected import: ${name}`);
    return modules.get(name);
  }, Uint8Array });
  return exports;
}

function harmonySlicedOffsetBuffer(byteOffset = 2352) {
  return {
    from(value, encoding) {
      const raw = Buffer.from(value, encoding);
      const sliced = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length);
      assert.equal(sliced.byteLength, raw.length);
      return {
        length: raw.length,
        byteOffset,
        buffer: sliced,
        copy(target, targetStart = 0, sourceStart = 0, sourceEnd = raw.length) {
          return raw.copy(target, targetStart, sourceStart, sourceEnd);
        }
      };
    }
  };
}

test('signs and encodes payload when HarmonyOS buffer has sliced ArrayBuffer and non-zero byteOffset', async () => {
  const exports = loadSigner({ bufferImpl: harmonySlicedOffsetBuffer(2352) });
  const expected = Buffer.from(VECTOR_PAYLOAD, 'utf8');

  const bytes = exports.deviceReceiptPayloadBytes(VECTOR_PAYLOAD);
  assert.equal(bytes.byteOffset, 0);
  assert.equal(bytes.byteLength, expected.length);
  assert.equal(bytes.buffer.byteLength, expected.length);
  assert.deepEqual(Buffer.from(bytes), expected);

  const empty = exports.deviceReceiptPayloadBytes('');
  assert.equal(empty.byteOffset, 0);
  assert.equal(empty.byteLength, 0);
  assert.equal(empty.buffer.byteLength, 0);

  const vectorSigner = new exports.Ed25519DeviceReceiptSigner(VECTOR_PUBLIC_KEY, VECTOR_PRIVATE_KEY);
  assert.equal(await vectorSigner.sign(VECTOR_PAYLOAD), VECTOR_ENVELOPE);

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const signer = new exports.Ed25519DeviceReceiptSigner(spki, pkcs8);
  const envelope = JSON.parse(await signer.sign(VECTOR_PAYLOAD));
  const signature = Buffer.from(envelope.signature.valueBase64, 'base64');
  assert.equal(signature.length, 64);
  assert.ok(verify(null, expected, publicKey, signature));
});

test('copies only the exact payload slice from a pooled slab into an owned Uint8Array', () => {
  const slab = Buffer.alloc(128, 0xaa);
  const exports = loadSigner({
    bufferImpl: {
      from(value, encoding) {
        const raw = Buffer.from(value, encoding);
        raw.copy(slab, 24);
        return Buffer.from(slab.buffer, slab.byteOffset + 24, raw.length);
      }
    }
  });
  const expected = Buffer.from(VECTOR_PAYLOAD, 'utf8');
  const bytes = exports.deviceReceiptPayloadBytes(VECTOR_PAYLOAD);
  slab.fill(0xff);
  assert.equal(bytes.byteOffset, 0);
  assert.equal(bytes.byteLength, expected.length);
  assert.equal(bytes.buffer.byteLength, expected.length);
  assert.deepEqual(Buffer.from(bytes), expected);
});
