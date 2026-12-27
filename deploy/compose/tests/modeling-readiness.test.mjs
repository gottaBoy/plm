import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const directory = dirname(fileURLToPath(import.meta.url));
const root = resolve(directory, '../../../..');
const script = join(root, 'scripts/modeling-readiness.sh');
const mockCurl = join(directory, 'fixtures/readiness-curl.mjs');
const composeFile = join(root, 'plm/deploy/compose/docker-compose-dev.yml');
const localPlmComposeFile = join(root, 'plm/deploy/compose/docker-compose-plm-local.yml');
const remoteComposeFile = join(root, 'plm/deploy/compose/docker-compose-modeling-remote.yml');
const envFile = join(root, 'plm/deploy/compose/.dev');
const credentials = {
  MODEL_READINESS_LOGINNAME: 'probe-user',
  MODEL_READINESS_PASSWORD: 'probe-password-secret',
};
const token = 'test-token-do-not-print';
const login = { http: '200', body: JSON.stringify({ token }) };
const ready = { http: '200', body: '[]' };

function renderCompose(files, overrides = {}) {
  return spawnSync('docker', [
    'compose',
    ...files.flatMap(file => ['-f', file]),
    '--env-file',
    envFile,
    '--profile',
    'modeling',
    'config',
    '--format',
    'json',
  ], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10000,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !key.startsWith('AIBIZ_DEV_') && !key.startsWith('AIBIZ_LOCAL_'))), ...overrides },
  });
}

test('nonroot UAA log tmpfs starts with its configured application owner', () => {
  const rendered = renderCompose([composeFile]);
  assert.equal(rendered.status, 0, 'The existing Compose source must render without deploying services');
  const service = JSON.parse(rendered.stdout).services['ibizlab-uaa-api'];
  assert.equal(service.pull_policy, 'never');
  assert.deepEqual(service.tmpfs, ['/opt/uaa/logs:rw,noexec,nosuid,size=64m,uid=65532,gid=65532,mode=0755']);
});

test('the formal Modeling Web service is local and does not use the remote runner', () => {
  const rendered = renderCompose([composeFile]);
  assert.equal(rendered.status, 0, rendered.stderr || rendered.error?.message);
  const service = JSON.parse(rendered.stdout).services.modelingweb;
  assert.equal(service.image, 'aibiz/modelingweb:local');
  assert.equal(service.build.context, join(root, 'modelingweb'));
  assert.equal(service.build.dockerfile, 'Dockerfile.modelingweb');
  assert.equal(service.pull_policy, 'never');
  assert.deepEqual(service.entrypoint, ['/start.sh']);
  assert.deepEqual(service.command, []);
  assert.deepEqual(service.tmpfs, ['/dist:uid=101,gid=101,mode=0755']);
  assert.ok(service.volumes.some(value =>
    value.type === 'bind' &&
    value.source === join(root, 'modelingweb/app/dist') &&
    value.target === '/opt/aibiz/local-dist' &&
    value.read_only === true));
  assert.doesNotMatch(service.image, /ibiz-cloud-web-runner/);
});

test('the remote Modeling Web overlay restores the previous runner configuration', () => {
  const rendered = renderCompose([composeFile, remoteComposeFile]);
  assert.equal(rendered.status, 0, rendered.stderr || rendered.error?.message);
  const service = JSON.parse(rendered.stdout).services.modelingweb;
  assert.equal(
    service.image,
    'swr.ap-southeast-1.myhuaweicloud.com/find1024/ibiz-cloud-web-runner:v9.0.7.40-alpha.19',
  );
  assert.equal(service.build, undefined);
  assert.deepEqual(service.command, [
    '/bin/sh',
    '-c',
    'cp /opt/aibiz/nginx-local.conf /etc/nginx/conf.d/nginx.conf && /bin/bash /opt/aibiz/local-start.sh',
  ]);
  assert.equal(service.entrypoint, null);
  assert.equal(service.tmpfs, undefined);
  assert.equal(
    service.volumes.some(value => value.target === '/opt/aibiz/local-dist'),
    false,
  );
});

test('the development Compose stack uses the local source-built Modeling image', () => {
  const compose = readFileSync(composeFile, 'utf8');
  const start = compose.indexOf('  modelingservice:\n');
  const end = compose.indexOf('\n\n  #modelingweb', start);
  assert.ok(start >= 0 && end > start, 'modelingservice block must exist');
  const service = compose.slice(start, end);
  assert.match(
    service,
    /image: \$\{AIBIZ_MODELING_IMAGE:-aibiz\/modelingservice-arm64:source-built\}/,
  );
  assert.match(service, /pull_policy: never/);
});

test('PLM embeds Modeling with the solution-system route context', () => {
  const rendered = renderCompose([composeFile]);
  assert.equal(rendered.status, 0, rendered.stderr || rendered.error?.message);
  const service = JSON.parse(rendered.stdout).services.plmweb;
  assert.match(
    service.environment.MODELINGWEBURL,
    /^http:\/\/127\.0\.0\.1:32009\/modeldesign\/#\/psdevslnsys=28F7326A-7C72-4C2D-A497-A16372ABBADC\/modelingindex\/-$/,
  );
});

test('Modeling mounts the freshly built local provider JAR', () => {
  const rendered = renderCompose([composeFile]);
  assert.equal(rendered.status, 0, rendered.stderr || rendered.error?.message);
  const service = JSON.parse(rendered.stdout).services.modelingservice;
  assert.ok(service.volumes.some(volume =>
    volume.type === 'bind' &&
    volume.source === join(root, 'ibiz-service-hub/ibiz-service-runner/ibizservicerunner-provider.jar') &&
    volume.target === '/ibizservicerunner-provider.jar' &&
    volume.read_only === true));
});

test('Modeling health requires an HTTP response, not an open TCP port', () => {
  const rendered = renderCompose([composeFile]);
  assert.equal(rendered.status, 0, rendered.stderr || rendered.error?.message);
  const healthcheck = JSON.parse(rendered.stdout).services.modelingservice.healthcheck;
  assert.equal(healthcheck.test[0], 'CMD-SHELL');
  assert.match(healthcheck.test[1], /curl .*--max-time 4 http:\/\/127\.0\.0\.1:32002\//);
  assert.match(healthcheck.test[1], /\$code.*401.*\$code.*200/);
  assert.doesNotMatch(healthcheck.test[1], /wait-for\.sh/);
});

test('the development Compose stack injects both Modeling datasource configurations', () => {
  const url = 'jdbc:mysql://fixture:3306/ibizapi?useUnicode=true';
  const rendered = renderCompose([composeFile], {
    AIBIZ_DEV_MODELING_SPRING_DATASOURCE_USERNAME: 'fixture-modeling-user',
    AIBIZ_DEV_MODELING_SPRING_DATASOURCE_PASSWORD: credentials.MODEL_READINESS_PASSWORD,
    AIBIZ_DEV_MODELING_SPRING_DATASOURCE_URL: url,
    AIBIZ_DEV_MODELING_SPRING_DATASOURCE_DEFAULTSCHEMA: 'ibizapi',
    AIBIZ_DEV_MODELING_SPRING_DATASOURCE_DYNAMIC_DATASOURCE_MASTER_USERNAME: 'fixture-modeling-master',
    AIBIZ_DEV_MODELING_SPRING_DATASOURCE_DYNAMIC_DATASOURCE_MASTER_PASSWORD: 'fixture-master-password',
    AIBIZ_DEV_MODELING_SPRING_DATASOURCE_DYNAMIC_DATASOURCE_MASTER_URL: url,
  });
  assert.equal(rendered.status, 0, rendered.stderr || rendered.error?.message);
  const service = JSON.parse(rendered.stdout).services.modelingservice;
  assert.equal(service.environment.SPRING_DATASOURCE_DRIVER_CLASS_NAME, 'com.mysql.cj.jdbc.Driver');
  assert.equal(service.environment.SPRING_DATASOURCE_USERNAME, 'fixture-modeling-user');
  assert.equal(service.environment.SPRING_DATASOURCE_PASSWORD, credentials.MODEL_READINESS_PASSWORD);
  assert.equal(service.environment.SPRING_DATASOURCE_URL, url);
  assert.equal(service.environment.SPRING_DATASOURCE_DEFAULTSCHEMA, 'ibizapi');
  assert.equal(
    service.environment.SPRING_DATASOURCE_DYNAMIC_DATASOURCE_MASTER_DRIVER_CLASS_NAME,
    'com.mysql.cj.jdbc.Driver',
  );
  assert.equal(service.environment.SPRING_DATASOURCE_DYNAMIC_DATASOURCE_MASTER_USERNAME, 'fixture-modeling-master');
  assert.equal(service.environment.SPRING_DATASOURCE_DYNAMIC_DATASOURCE_MASTER_PASSWORD, 'fixture-master-password');
  assert.equal(service.environment.SPRING_DATASOURCE_DYNAMIC_DATASOURCE_MASTER_URL, url);
});

test('the local PLM override has no database password or client secret fallback', () => {
  const rendered = renderCompose([composeFile, localPlmComposeFile], {
    AIBIZ_LOCAL_SPRING_DATASOURCE_DYNAMIC_DATASOURCE_DB2_URL: 'jdbc:mysql://fixture:3306/biz',
    AIBIZ_LOCAL_CLOUD_CLIENTSECRET: 'fixture-client-secret',
  });
  assert.equal(rendered.status, 0, rendered.stderr || rendered.error?.message);
  const environment = JSON.parse(rendered.stdout).services.plmservice.environment;
  assert.equal(environment.SPRING_DATASOURCE_PASSWORD, '');
  assert.equal(environment.SPRING_DATASOURCE_DYNAMIC_DATASOURCE_DB2_PASSWORD, '');
  assert.equal(environment.SPRING_DATASOURCE_DYNAMIC_DATASOURCE_DB2_URL, 'jdbc:mysql://fixture:3306/biz');
  assert.equal(environment.CLOUD_CLIENTSECRET, 'fixture-client-secret');
});

function probe(t, responses, overrides = {}, { missingCurl = false } = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'plm-readiness-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const callsFile = join(temp, 'calls.jsonl');
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('MODEL_READINESS_') || key === 'SERVER_PORT') delete env[key];
  }
  Object.assign(env, overrides, {
    TMPDIR: temp,
    TEST_CURL_RESPONSES: JSON.stringify(responses),
    TEST_CURL_CALLS: callsFile,
    TEST_NODE: process.execPath,
    TEST_MOCK_CURL: mockCurl,
    TEST_READINESS_SCRIPT: script,
  });
  if (missingCurl) env.PATH = temp;

  const wrapper = missingCurl
    ? '. "$TEST_READINESS_SCRIPT"'
    : 'curl() { "$TEST_NODE" "$TEST_MOCK_CURL" "$@"; }\n. "$TEST_READINESS_SCRIPT"';
  const result = spawnSync('/bin/sh', ['-c', wrapper], {
    env,
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  const calls = existsSync(callsFile)
    ? readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    : [];
  const output = `${result.stdout}${result.stderr}`;
  for (const secret of [token, credentials.MODEL_READINESS_PASSWORD]) {
    assert.ok(!output.includes(secret), 'Probe output must not disclose credentials or tokens');
  }
  for (const call of calls) {
    assert.equal(call.mode, 0o600, 'Response files must be private');
    assert.equal(existsSync(call.output), false, 'Response files must be removed after the probe');
  }
  return { ...result, calls };
}

function option(call, name) {
  return call.args[call.args.indexOf(name) + 1];
}

function headers(call) {
  return call.args.flatMap((value, index) => value === '-H' ? [call.args[index + 1]] : []);
}

test('logs in through UAA, then performs the actual read-only PLM POST', t => {
  const result = probe(t, [login, ready], credentials);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls.length, 2);
  const [auth, api] = result.calls;
  assert.equal(auth.args.at(-1), 'http://ibizlab-uaa-api:32666/v7/login');
  assert.deepEqual(JSON.parse(option(auth, '--data-raw')), {
    loginname: credentials.MODEL_READINESS_LOGINNAME,
    password: credentials.MODEL_READINESS_PASSWORD,
  });
  assert.equal(api.args.at(-1), 'http://127.0.0.1:30251/ibizservicerunner/serviceapi/psdelogics/fetchdefault');
  assert.deepEqual(JSON.parse(option(api, '--data-raw')), { page: 0, size: 1 });
  assert.ok(headers(api).includes(`Authorization: Bearer ${token}`));
  assert.ok(headers(api).includes('Content-Type: application/json'));
  assert.equal(option(auth, '--connect-timeout'), '2');
  assert.equal(option(api, '--connect-timeout'), '2');
  assert.equal(option(auth, '--max-time'), '5');
  assert.equal(option(api, '--max-time'), '8');
  assert.equal(auth.args[0], '-q');
  assert.equal(api.args[0], '-q');
});

test('an explicit authentication URL remains configurable', t => {
  const url = 'http://configured-uaa.invalid:32666/v7/login';
  const result = probe(t, [login, ready], {
    ...credentials,
    MODEL_READINESS_AUTH_URL: url,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls[0].args.at(-1), url);
});

test('a supplied token bypasses login and preserves the configured API URL', t => {
  const url = 'http://127.0.0.1:30252/ibizservicerunner/serviceapi/psdelogics/fetchdefault';
  const result = probe(t, [ready], {
    ...credentials,
    MODEL_READINESS_TOKEN: token,
    MODEL_READINESS_URL: url,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls.length, 1);
  assert.equal(result.calls[0].args.at(-1), url);
  assert.ok(headers(result.calls[0]).includes(`Authorization: Bearer ${token}`));
});

test('the default API URL honors SERVER_PORT', t => {
  const result = probe(t, [ready], {
    MODEL_READINESS_TOKEN: token,
    SERVER_PORT: '30252',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls[0].args.at(-1), 'http://127.0.0.1:30252/ibizservicerunner/serviceapi/psdelogics/fetchdefault');
});

test('the OAuth access_token response is still supported', t => {
  const result = probe(t, [
    { body: JSON.stringify({ access_token: token }) },
    ready,
  ], credentials);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(headers(result.calls[1]).includes(`Authorization: Bearer ${token}`));
});

test('missing credentials fail before making any request', t => {
  for (const overrides of [
    {},
    { MODEL_READINESS_LOGINNAME: credentials.MODEL_READINESS_LOGINNAME },
    { MODEL_READINESS_PASSWORD: credentials.MODEL_READINESS_PASSWORD },
  ]) {
    const result = probe(t, [], overrides);
    assert.equal(result.status, 1);
    assert.equal(result.calls.length, 0);
    assert.match(result.stderr, /no token or login credentials/);
  }
});

for (const http of ['301', '302', '401', '403', '404', '500', '503']) {
  test(`authentication HTTP ${http} fails even when a token is present`, t => {
    const result = probe(t, [{ ...login, http }], credentials);
    assert.equal(result.status, 1);
    assert.equal(result.calls.length, 1);
    assert.match(result.stderr, new RegExp(`authentication returned HTTP ${http}`));
  });
}

test('authentication HTTP 200 without a nonempty token fails', t => {
  for (const body of ['', '{}', '{"token":""}', '{"token":null}', '<html>Sign in</html>']) {
    const result = probe(t, [{ http: '200', body }], credentials);
    assert.equal(result.status, 1);
    assert.equal(result.calls.length, 1);
    assert.match(result.stderr, /authentication response has no token/);
  }
});

for (const exit of [7, 28]) {
  test(`authentication curl exit ${exit} fails, including partial HTTP 200 responses`, t => {
    const result = probe(t, [{ ...login, exit }], credentials);
    assert.equal(result.status, 1);
    assert.equal(result.calls.length, 1);
    assert.match(result.stderr, new RegExp(`authentication transport failed \\(curl exit ${exit}\\)`));
  });
}

for (const http of ['301', '302', '401', '403', '404', '500', '503']) {
  test(`PLM business POST HTTP ${http} is not ready`, t => {
    const result = probe(t, [login, { ...ready, http }], credentials);
    assert.equal(result.status, 1);
    assert.equal(result.calls.length, 2);
    assert.match(result.stderr, /PLM API/);
    assert.ok(result.stderr.includes(http));
  });
}

for (const exit of [7, 28]) {
  test(`PLM curl exit ${exit} fails even after receiving a partial HTTP 200 array`, t => {
    const result = probe(t, [login, { ...ready, exit }], credentials);
    assert.equal(result.status, 1);
    assert.equal(result.calls.length, 2);
    assert.match(result.stderr, new RegExp(`PLM API transport failed \\(curl exit ${exit}\\)`));
  });
}

test('whitespace and empty arrays are accepted; no records are required', t => {
  for (const body of ['[]', '\n  []\r\n', '[\n  {"id":"read-only-fixture"}\n]\n']) {
    const result = probe(t, [{ http: '200', body }], { MODEL_READINESS_TOKEN: token });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('empty, non-array and incomplete API response bodies are not ready', t => {
  for (const body of [
    '', 'null', '{}', '<html>Sign in</html>', '{"error":"not ready"}',
    '{"data":\n[]\n}', '[', '[{"id":"incomplete"}', '[] trailing-text',
  ]) {
    const result = probe(t, [{ http: '200', body }], { MODEL_READINESS_TOKEN: token });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /non-array or incomplete/);
  }
});

test('missing curl reports a dependency failure without attempting a request', t => {
  const result = probe(t, [], credentials, { missingCurl: true });
  assert.equal(result.status, 1);
  assert.equal(result.calls.length, 0);
  assert.match(result.stderr, /curl is unavailable/);
});
