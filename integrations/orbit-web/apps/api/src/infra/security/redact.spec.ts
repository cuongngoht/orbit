import assert from "node:assert/strict";
import { test } from "node:test";
import { bounded, redactSecrets, redactShapes, redactWritten, tail } from "./redact.js";

const GH = `gho_${"A1b2C3d4E5".repeat(4)}`;
const PAT = `github_pat_${"a".repeat(30)}_${"B".repeat(20)}`;
const ANT = `sk-ant-oat01-${"x".repeat(40)}`;

test("GitHub and Anthropic tokens are masked wherever they appear", () => {
  const out = redactSecrets(`token ${GH} and ${PAT} and key ${ANT}`);
  assert.doesNotMatch(out, /gho_|github_pat_|sk-ant-/);
  assert.match(out, /\[redacted-github-token\]/);
  assert.match(out, /\[redacted-anthropic-key\]/);
});

test("an Enterprise API key is masked whole, in a header or cut short, and only its shape is", () => {
  const key = `orbk_0b9f6c1e-3d2a-4c5b-8e7f-123456789abc_${"Zx9-_".repeat(8)}abc`;
  for (const text of [`key=${key}`, `Authorization: Bearer ${key}`, `${key.slice(0, 60)}…`, `"${key}"`]) {
    const out = redactSecrets(text);
    assert.doesNotMatch(out, /orbk_0b9f6c1e/, text);
    assert.doesNotMatch(out, /Zx9-_/, text);
  }
  assert.equal(redactSecrets("the orbk_ prefix names a key"), "the orbk_ prefix names a key");
});

test("an event source's signing secret is masked whole, in a header or cut short, and only its shape is", () => {
  const secret = `orbwh_${"Qw3-_".repeat(8)}abc`;
  for (const text of [`secret=${secret}`, `Authorization: Basic ${secret}`, `${secret.slice(0, 30)}…`, `"${secret}"`, `{"note":"line\\n${secret}"}`]) {
    const out = redactSecrets(text);
    assert.doesNotMatch(out, /Qw3-_/, text);
  }
  assert.match(redactSecrets(`key ${secret}`), /\[redacted-webhook-secret\]/);
  assert.equal(redactSecrets("the orbwh_ prefix names a source's secret"), "the orbwh_ prefix names a source's secret");
});

test("a credential is masked where JSON text escapes what comes just before it -- a stream line, a tool's input", () => {
  const key = `orbk_0b9f6c1e-3d2a-4c5b-8e7f-123456789abc_${"Zx9-_".repeat(8)}abc`;
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
  // Each line as a process printed it, and the part of it that must not survive.
  const lines: [string, string][] = [
    [key, "Zx9-_"],
    [GH, GH],
    [PAT, PAT],
    [ANT, ANT],
    [jwt, "dozjgNryP4J3"],
    ["AKIAABCDEFGHIJKLMNOP", "AKIAABCDEFGHIJKLMNOP"],
    ["Bearer abcdefghijklmnopqrstuvwxyz012345", "abcdefghijklmnop"],
    ["Basic dXNlcjpwYXNzd29yZA==", "dXNlcjpwYXNzd29yZA"],
    ["GH_TOKEN=abc123secret", "abc123secret"],
    ['export MY_SECRET="plain-value" && run', "plain-value"],
    ["https://user:s3cret@example.com/x", "s3cret"],
  ];
  for (const before of ["\n", "\t", "\r", "\u0007", " "])
    for (const [line, secret] of lines) {
      const json = JSON.stringify({ type: "tool_use", input: { content: `first line${before}${line}` } });
      assert.equal(redactSecrets(json).includes(secret), false, `${JSON.stringify(before)} then ${line}: ${redactSecrets(json)}`);
    }
});

test("a gh hosts file line, a header and a URL with a password lose their secret", () => {
  assert.equal(redactSecrets(`    oauth_token: ${GH}`), "    oauth_token: [redacted-github-token]");
  assert.equal(redactSecrets("Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345"), "Authorization: Bearer [redacted]");
  assert.equal(redactSecrets("https://user:s3cret@example.com/x"), "https://[redacted]@example.com/x");
});

test("an assignment of a secret-named variable is masked, ordinary code is not", () => {
  assert.equal(redactSecrets("GH_TOKEN=abc123"), "GH_TOKEN=[redacted]");
  assert.equal(redactSecrets('ANTHROPIC_API_KEY: "zzz"'), "ANTHROPIC_API_KEY: [redacted]");
  assert.equal(redactSecrets("const token = getToken();"), "const token = getToken();");
  assert.equal(redactShapes("API_KEY=abc"), "API_KEY=abc", "a diff keeps code as written; only token shapes are masked there");
});

test("headers handed to a client in a variable are masked whatever scheme they use", () => {
  assert.equal(redactSecrets("OTEL_EXPORTER_OTLP_HEADERS=x-api-key=abc123"), "OTEL_EXPORTER_OTLP_HEADERS=[redacted]");
  assert.equal(redactSecrets("OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer abcdefghijklmnopqrstuvwxyz0123456789").includes("abcdefghijklmnop"), false);
});

test("JWTs, cloud keys and private keys are masked", () => {
  assert.equal(redactSecrets("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"), "[redacted-jwt]");
  assert.equal(redactSecrets("AKIAABCDEFGHIJKLMNOP"), "[redacted-access-key]");
  assert.equal(redactSecrets("-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----"), "[redacted-private-key]");
});

test("bounded and tail keep output small and masked", () => {
  assert.deepEqual(bounded("abcdef", 3), { text: "abc", truncated: true });
  assert.deepEqual(bounded("ab", 3), { text: "ab", truncated: false });
  assert.equal(tail(`a\nb\nc\nGH_TOKEN=${GH}\n`, 2), "c\nGH_TOKEN=[redacted-github-token]");
  assert.equal(tail("x\nMY_SECRET=plain\n", 1), "MY_SECRET=[redacted]");
});

test("what a person wrote keeps its words, and no credential: speaking of one gives nothing away", () => {
  for (const plain of [
    "Check that the token authentication-service answers, and Basic authentication too.", "API_KEY: see the vault", "Mỗi ngày kiểm tra các bug được giao cho tôi.", "毎朝9時にacme/toolsのissueを確認", "SECURITY_HEADERS=on", "https://dev.azure.com/acme/web",
  ]) assert.equal(redactWritten(plain), plain);
  const github = `ghp_${"a1B2c3D4e5".repeat(4)}`;
  assert.equal(redactWritten(`Dùng ${github} để đọc repo`), "Dùng [redacted-github-token] để đọc repo");
  assert.equal(redactWritten("Bearer abcdefgh12345678 please"), "Bearer [redacted] please");
  assert.equal(redactWritten("DB_PASSWORD=hunter2 and DB_PASSWORD=correcthorsebatterystaple"), "DB_PASSWORD=[redacted] and DB_PASSWORD=[redacted]");
  assert.equal(redactWritten("clone https://an:s3cret@github.com/acme/tools"), "clone https://[redacted]@github.com/acme/tools");
  assert.equal(redactWritten(redactWritten(`${github} DB_PASSWORD=hunter2`)), "[redacted-github-token] DB_PASSWORD=[redacted]", "and once is enough");
});
