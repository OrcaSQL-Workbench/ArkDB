import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const SAMPLES = new URL('../../examples/mysql-device-acceptance/entry/src/main/ets/sample/',
  import.meta.url);
const EXPECTED_CANCELLATION_SQL =
  'SELECT SLEEP(10) FROM (SELECT 1 UNION ALL SELECT 2) AS t';
const SINGLE_ROW_SLEEP_SQL = 'SELECT SLEEP(10), 1';

const ArkDbErrorKind = {
  Validation: 'validation',
  Tls: 'tls',
  Server: 'server',
  Cancelled: 'cancelled'
};
const ConnectionState = {
  Idle: 'idle',
  Ready: 'ready',
  Querying: 'querying',
  Closed: 'closed'
};
const CancellationOutcome = {
  Requested: 'requested',
  NotRunning: 'not-running'
};
const ServerFamily = {
  MySQL: 'MySQL',
  MariaDB: 'MariaDB'
};
const SslMode = {
  VERIFY_IDENTITY: 'verify_identity'
};
const MySqlParameterType = {
  UInt64: 'uint64',
  Decimal: 'decimal',
  Binary: 'binary',
  Text: 'text'
};

class ArkDbError extends Error {
  constructor(kind, message, code, sqlState, nativeCode) {
    super(message);
    this.kind = kind;
    this.code = code;
    this.sqlState = sqlState;
    this.nativeCode = nativeCode;
  }

  static tls(message, nativeCode) {
    return new ArkDbError(ArkDbErrorKind.Tls, message, undefined, undefined, nativeCode);
  }

  static server(message, code, sqlState) {
    return new ArkDbError(ArkDbErrorKind.Server, message, code, sqlState);
  }
}

class ConnectionConfig {
  constructor() {
    this.host = '';
    this.port = 3306;
    this.user = '';
    this.defaultSchema = '';
    this.ssl = { mode: '', caCertPath: '' };
  }

  validate() {
    return this.host.trim().length > 0 && this.user.trim().length > 0 &&
      Number.isSafeInteger(this.port) && this.port >= 1 && this.port <= 65535
      ? []
      : [new ArkDbError(ArkDbErrorKind.Validation, 'Invalid config')];
  }
}

class MySqlParameter {
  constructor(type, value) {
    this.type = type;
    this.value = value;
  }
}

function loadMysqlDeviceRuntime() {
  const modules = new Map([
    ['@kit.BasicServicesKit', {
      deviceInfo: { deviceType: 'tablet', sdkApiVersion: 24, osFullName: 'HarmonyOS 6.1.1' },
      systemDateTime: { getUptime: () => 1, TimeType: { STARTUP: 0 } }
    }],
    ['@arkdb/mysql', {
      ArkDbError,
      ArkDbErrorKind,
      CancellationOutcome,
      ConnectionConfig,
      ConnectionState,
      MySqlDriverFactory: class {},
      MySqlParameter,
      MySqlParameterType,
      MySqlServerInfo: class {},
      ServerFamily,
      SslMode
    }],
    ['./DeviceReceiptSigner', { Ed25519DeviceReceiptSigner: class {} }]
  ]);

  function load(name) {
    if (!modules.has(name)) {
      if (!name.startsWith('./')) throw new Error(`Unknown module: ${name}`);
      const source = readFileSync(new URL(`${name}.ets`, SAMPLES), 'utf8');
      const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
      }).outputText;
      const exports = {};
      const execute = vm.compileFunction(compiled, [
        'exports', 'require', 'Sendable', 'Uint8Array', 'Date', 'Error', 'Promise', 'setTimeout'
      ]);
      execute(exports, load, (type) => type, Uint8Array, Date, Error, Promise, setTimeout);
      modules.set(name, exports);
    }
    return modules.get(name);
  }

  return {
    ...load('./DeviceEvidenceIdentity'),
    ...load('./Messages'),
    ...load('./DeviceAcceptanceRunner')
  };
}

function createValidBinding(DeviceEvidenceIdentity) {
  return Object.assign(new DeviceEvidenceIdentity(), {
    enabled: true,
    challengeId: '11'.repeat(16),
    receiptNonce: '22'.repeat(32),
    schemaChallenge: '33'.repeat(32),
    createdAt: '2026-11-01T00:00:00.000Z',
    expiresAt: '2026-11-02T00:00:00.000Z',
    suiteId: 'arkdb.mysql.device-acceptance',
    caseManifestSha256: '44'.repeat(32),
    releaseSetSha256: '55'.repeat(32),
    repository: 'OrcaSQL-Workbench/ArkDB',
    driver: 'mysql',
    packageName: '@arkdb/mysql',
    version: '1.1.0',
    sourceCommit: '66'.repeat(20),
    artifactSha256: '77'.repeat(32),
    artifactByteLength: 230327,
    consumerFingerprint: '88'.repeat(32),
    acceptanceFingerprint: '99'.repeat(32),
    publicKeySpkiBase64: 'MCowBQYDK2VwAyEADb/Cqqww74MVIcezIun9Mh1lbnx3cw9Qy9vYztWx2NA=',
    publicKeySpkiSha256: 'aa'.repeat(32),
    privateKeyPkcs8Base64: 'MC4CAQAwBQYDK2VwBCIEIPFypge0/4Q4Nj+g3rdkq1waRD/wmRetRJ4eUBT0D86S',
    format: 'bytecode-har',
    compatibleSdkVersion: 24,
    compatibleSdkType: 'HarmonyOS',
    useNormalizedOHMUrl: true,
    buildMode: 'release'
  });
}

function createValidRequest(DeviceAcceptanceRequest) {
  return Object.assign(new DeviceAcceptanceRequest(), {
    host: 'mysql84.synthetic.invalid',
    mismatchHost: 'mismatch.synthetic.invalid',
    port: 3306,
    user: 'arkdb_ro',
    password: 'synthetic-password',
    schema: 'arkdb_acceptance',
    caCertPath: '',
    profile: 'M1',
    features: '',
    signedHapSha256: '99'.repeat(32),
    operatorEvidenceId: 'operator-evidence-001'
  });
}

async function runAcceptance({ cancellationBehavior = 'mysql-8.4' } = {}) {
  const {
    DeviceAcceptanceRunner, DeviceAcceptanceRequest, DeviceEvidenceIdentity
  } = loadMysqlDeviceRuntime();
  const binding = createValidBinding(DeviceEvidenceIdentity);
  const queries = [];
  const checkedErrorCodes = [];
  let pingCalls = 0;
  let pendingCancellation = null;

  const positive = {
    state: ConnectionState.Idle,
    serverInfo: {
      family: ServerFamily.MySQL,
      version: '8.4.13',
      authPlugin: 'caching_sha2_password',
      tlsActive: true,
      capabilities: 0x01000000
    },
    features: {
      cancellation: {
        async cancel() {
          const pending = pendingCancellation;
          pendingCancellation = null;
          positive.state = ConnectionState.Ready;
          if (cancellationBehavior === 'not-running') {
            if (pending !== null) pending.reject(ArkDbError.server('Query execution was interrupted', 1317, '70100'));
            return { outcome: CancellationOutcome.NotRunning };
          }
          if (pending !== null) {
            if (cancellationBehavior === 'unrelated-error') {
              pending.reject(ArkDbError.server('Unknown error', 1105, 'HY000'));
            } else if (cancellationBehavior === 'completed-row' || pending.sql === SINGLE_ROW_SLEEP_SQL) {
              // MySQL 8.4 KILL QUERY interrupts single-row SELECT SLEEP(10), 1 with row (1, 1) and exit 0.
              pending.resolve({ rows: [[1, 1]] });
            } else if (pending.sql === EXPECTED_CANCELLATION_SQL) {
              pending.reject(ArkDbError.server('Query execution was interrupted', 1317, '70100'));
            } else {
              pending.resolve({ rows: [[1]] });
            }
          }
          return { outcome: CancellationOutcome.Requested };
        },
        isInterruptionError(error) {
          checkedErrorCodes.push(error.code);
          return error.kind === ArkDbErrorKind.Server && error.code === 1317;
        }
      }
    },
    mysqlFeatures: {
      prepared: {
        async execute(_sql, parameters) {
          if (parameters.length === 1 && parameters[0].value === binding.challengeId) {
            return { rows: [[binding.schemaChallenge]] };
          }
          return { rows: [[9007199254740993n, '12.34', new Uint8Array([0x00, 0x7f, 0xff])]] };
        }
      }
    },
    async connect() {
      positive.state = ConnectionState.Ready;
    },
    async query(sql) {
      queries.push(sql);
      if (sql.includes('required_missing_table')) {
        throw ArkDbError.server('Table does not exist', 1146, '42S02');
      }
      if (sql.includes('SLEEP(')) {
        positive.state = ConnectionState.Querying;
        return new Promise((resolve, reject) => {
          pendingCancellation = { sql, resolve, reject };
        });
      }
      return { rows: [[1]] };
    },
    async ping() {
      pingCalls += 1;
      positive.state = ConnectionState.Ready;
    },
    async close() {
      positive.state = ConnectionState.Closed;
    }
  };

  const mismatch = {
    state: ConnectionState.Idle,
    serverInfo: {},
    async connect() {
      throw ArkDbError.tls('Hostname mismatch', 'TLS_HOSTNAME_MISMATCH');
    },
    async close() {
      mismatch.state = ConnectionState.Closed;
    }
  };

  let created = 0;
  let signedPayload = '';
  const runner = new DeviceAcceptanceRunner(
    { createConnection: () => (created++ === 0 ? positive : mismatch) },
    binding,
    { read: () => ({ deviceType: 'tablet', sdkApiVersion: 24, osFullName: 'HarmonyOS 6.1.1' }) },
    { wait: async () => {} },
    {
      async sign(payload) {
        signedPayload = payload;
        return JSON.stringify({ schemaVersion: 1, payload });
      }
    }
  );

  const response = await runner.run(createValidRequest(DeviceAcceptanceRequest));
  const payload = signedPayload.length > 0 ? JSON.parse(signedPayload) : null;
  const cancellationCase = payload?.cases.find((entry) => entry.id === 'cancellation') ?? null;
  return { response, queries, checkedErrorCodes, pingCalls, cancellationCase };
}

test('MySQL device acceptance uses a multi-row read-only cancellation probe that raises error 1317 on MySQL 8.4 KILL QUERY', async () => {
  const { response, queries, checkedErrorCodes, pingCalls, cancellationCase } = await runAcceptance({
    cancellationBehavior: 'mysql-8.4'
  });

  assert.equal(queries.includes(EXPECTED_CANCELLATION_SQL), true);
  assert.equal(queries.includes(SINGLE_ROW_SLEEP_SQL), false);
  assert.deepEqual(checkedErrorCodes, [1317]);
  assert.equal(cancellationCase?.status, 'pass');
  assert.equal(pingCalls, 1);
  assert.equal(response.ok, true);
  assert.equal(response.passed, 8);
  assert.equal(response.failures, 0);
  assert.equal(response.errors, 0);
});

test('MySQL device acceptance fails cancellation when the sleep probe completes with row (1, 1) instead of error 1317', async () => {
  const { response, queries, checkedErrorCodes, pingCalls, cancellationCase } = await runAcceptance({
    cancellationBehavior: 'completed-row'
  });

  assert.equal(queries.includes(EXPECTED_CANCELLATION_SQL), true);
  assert.deepEqual(checkedErrorCodes, []);
  assert.equal(cancellationCase?.status, 'fail');
  assert.equal(pingCalls, 0);
  assert.equal(response.ok, false);
  assert.equal(response.passed, 7);
  assert.equal(response.failures, 1);
  assert.equal(response.errors, 0);
});

test('MySQL device acceptance fails cancellation on NotRunning or non-1317 server errors', async () => {
  for (const [cancellationBehavior, expectedCodes] of [['not-running', []], ['unrelated-error', [1105]]]) {
    const { response, queries, checkedErrorCodes, pingCalls, cancellationCase } = await runAcceptance({
      cancellationBehavior
    });

    assert.equal(queries.includes(EXPECTED_CANCELLATION_SQL), true, cancellationBehavior);
    assert.deepEqual(checkedErrorCodes, expectedCodes, cancellationBehavior);
    assert.equal(cancellationCase?.status, 'fail', cancellationBehavior);
    assert.equal(pingCalls, 0, cancellationBehavior);
    assert.equal(response.ok, false, cancellationBehavior);
    assert.equal(response.passed, 7, cancellationBehavior);
    assert.equal(response.failures, 1, cancellationBehavior);
    assert.equal(response.errors, 0, cancellationBehavior);
  }
});
