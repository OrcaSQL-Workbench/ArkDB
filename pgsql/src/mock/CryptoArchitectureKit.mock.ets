/**
 * Local Hypium replaces platform CryptoKit calls. This fixture validates the CryptoKit
 * PBKDF2|SHA256 algorithm and PBKDF2Spec field mapping and returns only independently pinned
 * RFC 6070 / RFC 7677 known-answer bytes for HarmonyPostgresAuthPlatform unit tests.
 */
export namespace cryptoFramework {
  export class DataBlob {
    data: Uint8Array;

    constructor(data: Uint8Array) {
      this.data = data;
    }
  }

  export interface PBKDF2Spec {
    algName: string;
    password: string | Uint8Array;
    salt: Uint8Array;
    iterations: number;
    keySize: number;
  }

  export class MockKdf {
    async generateSecret(spec: PBKDF2Spec): Promise<DataBlob> {
      if (spec === null || spec === undefined || spec.algName !== 'PBKDF2' ||
        !(spec.password instanceof Uint8Array) || !(spec.salt instanceof Uint8Array) ||
        !Number.isInteger(spec.iterations) || !Number.isInteger(spec.keySize)) {
        throw new Error('Invalid PBKDF2Spec fixture input');
      }
      return new DataBlob(hexBytes(pbkdf2Hex(
        bytesHex(spec.password), bytesHex(spec.salt), spec.iterations, spec.keySize)));
    }
  }

  export function createKdf(algorithm: string): MockKdf {
    if (algorithm !== 'PBKDF2|SHA256') {
      throw new Error('Unsupported KDF fixture algorithm: ' + algorithm);
    }
    return new MockKdf();
  }
}

function pbkdf2Hex(passwordHex: string, saltHex: string,
  iterations: number, keySize: number): string {
  if (passwordHex === '70617373776f7264' && saltHex === '73616c74' &&
    iterations === 2 && keySize === 32) {
    return 'ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43';
  }
  if (passwordHex === '70656e63696c' && saltHex === '5b6d99689d12358eeca04b141236fa81' &&
    iterations === 4096 && keySize === 32) {
    return 'c4a49510323ab4f952cac1fa99441939e78ea74d6be81ddf7096e87513dc615d';
  }
  throw new Error('Unexpected PBKDF2 fixture input');
}

function bytesHex(bytes: Uint8Array): string {
  let hex = '';
  for (let index = 0; index < bytes.length; index += 1) {
    const value = bytes[index].toString(16);
    hex += value.length === 1 ? '0' + value : value;
  }
  return hex;
}

function hexBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = parseInt(hex.substring(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

export default cryptoFramework;
