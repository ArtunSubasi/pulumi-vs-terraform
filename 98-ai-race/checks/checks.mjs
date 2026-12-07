import { isDeepStrictEqual } from "node:util";
import { DynamoDBClient, DescribeTableCommand } from "@aws-sdk/client-dynamodb";
import { EventBridgeClient, DescribeEventBusCommand, DescribeRuleCommand, ListTargetsByRuleCommand } from "@aws-sdk/client-eventbridge";
import { LambdaClient, GetFunctionCommand } from "@aws-sdk/client-lambda";
import { ApiGatewayV2Client, GetApisCommand } from "@aws-sdk/client-apigatewayv2";

export const WAVES = [
  { wave: 1, key: "table",  label: "Table" },
  { wave: 2, key: "bus",    label: "Bus" },
  { wave: 3, key: "lambda", label: "λ" },
  { wave: 4, key: "api",    label: "API" },
  { wave: 5, key: "e2e",    label: "E2E" },
];

const EXPECTED_PATTERN = { source: ["race.api"] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Thrown inside a check to end it red with a readable detail.
class Red extends Error {}
const red = (detail) => { throw new Red(detail); };

const clientCache = new Map();
function clients({ region, timeoutMs }) {
  const k = `${region}|${timeoutMs}`;
  if (!clientCache.has(k)) {
    const config = { region, maxAttempts: 2, requestHandler: { requestTimeout: timeoutMs, connectionTimeout: timeoutMs } };
    clientCache.set(k, {
      dynamo: new DynamoDBClient(config),
      events: new EventBridgeClient(config),
      lambda: new LambdaClient(config),
      apigw: new ApiGatewayV2Client(config),
    });
  }
  return clientCache.get(k);
}

// AWS call that turns "not found" into a red light named after the resource.
async function call(client, command, what) {
  try {
    return await client.send(command);
  } catch (err) {
    if (err.name === "ResourceNotFoundException" || err.name === "NotFoundException") red(`${what} missing`);
    throw err;
  }
}

async function http(method, url, timeoutMs) {
  const res = await fetch(url, { method, signal: AbortSignal.timeout(timeoutMs) });
  let body = null;
  try { body = await res.json(); } catch {}
  return { status: res.status, body };
}

// A fresh route or stage answers 404 for a few seconds. With settleMs > 0 (the verify CLI),
// a 404 is retried until then; the observer polls anyway and keeps settleMs at 0.
async function post(url, o) {
  const start = Date.now();
  for (;;) {
    // An unreachable endpoint (fresh DNS name, timeout) means "not there yet": red, not error.
    const res = await http("POST", url, o.timeoutMs).catch((err) => red(`${err.name}: ${err.message}`));
    if (res.status !== 404 || Date.now() - start >= o.settleMs) return res;
    await sleep(o.pollMs);
  }
}

async function findApi(c, name) {
  let NextToken;
  do {
    const page = await c.apigw.send(new GetApisCommand({ NextToken }));
    const api = page.Items?.find((a) => a.Name === name);
    if (api) return api;
    NextToken = page.NextToken;
  } while (NextToken);
  red(`api ${name} missing`);
}

const checks = {
  async table(c, p) {
    const name = `${p}items`;
    const { Table } = await call(c.dynamo, new DescribeTableCommand({ TableName: name }), `table ${name}`);
    if (Table.TableStatus !== "ACTIVE") red(`table ${name} ${Table.TableStatus}`);
    return `table ${name} ACTIVE`;
  },

  async bus(c, p) {
    const bus = `${p}bus`, rule = `${p}rule`;
    await call(c.events, new DescribeEventBusCommand({ Name: bus }), `bus ${bus}`);
    const { EventPattern } = await call(c.events, new DescribeRuleCommand({ Name: rule, EventBusName: bus }), `rule ${rule}`);
    let pattern;
    try { pattern = JSON.parse(EventPattern); } catch {}
    if (!isDeepStrictEqual(pattern, EXPECTED_PATTERN)) red(`rule ${rule} pattern ${EventPattern ?? "empty"}`);
    return `bus ${bus}, rule ${rule} ok`;
  },

  async lambda(c, p) {
    const arns = {};
    for (const fn of [`${p}api`, `${p}writer`]) {
      const { Configuration } = await call(c.lambda, new GetFunctionCommand({ FunctionName: fn }), `function ${fn}`);
      if (Configuration.State !== "Active") red(`function ${fn} ${Configuration.State}`);
      arns[fn] = Configuration.FunctionArn;
    }
    const rule = `${p}rule`, writer = `${p}writer`;
    const targets = [];
    let NextToken;
    do {
      const page = await call(c.events, new ListTargetsByRuleCommand({ Rule: rule, EventBusName: `${p}bus`, NextToken }), `rule ${rule}`);
      targets.push(...(page.Targets ?? []));
      NextToken = page.NextToken;
    } while (NextToken);
    if (!targets.some((t) => t.Arn === arns[writer])) red(`rule ${rule} has no target ${writer}`);
    return `functions Active, ${rule} → ${writer}`;
  },

  async api(c, p, o) {
    const { ApiEndpoint } = await findApi(c, `${p}api`);
    const { status } = await post(`${ApiEndpoint}/race`, o);
    if (status < 200 || status > 299) red(`POST /race → ${status}`);
    return `POST /race → ${status}`;
  },

  async e2e(c, p, o) {
    const { ApiEndpoint } = await findApi(c, `${p}api`);
    const res = await post(`${ApiEndpoint}/race`, o);
    const id = res.body?.id;
    if (res.status < 200 || res.status > 299 || !id) red(`POST /race → ${res.status}, no id`);
    const start = Date.now();
    let last = "none";
    while (Date.now() - start < o.e2eTimeoutMs) {
      await sleep(o.pollMs);
      try {
        const get = await http("GET", `${ApiEndpoint}/race/${id}`, o.timeoutMs);
        if (get.status === 200 && get.body?.id === id) {
          return `item ${id} after ${((Date.now() - start) / 1000).toFixed(1)} s`;
        }
        last = get.status;
      } catch (err) {
        last = err.name;
      }
    }
    red(`item ${id} not found after ${o.e2eTimeoutMs / 1000} s (last GET ${last})`);
  },
};

const oneLine = (s) => String(s).split("\n")[0].slice(0, 140);

// opts.pollMs / opts.e2eTimeoutMs exist for tests; the defaults are the contract's 1 s / 10 s.
// opts.settleMs: how long a 404 from a just-deployed API is retried (verify CLI: 10 s).
export async function runCheck(wave, opts = {}) {
  const w = WAVES.find((x) => x.wave === Number(wave));
  if (!w) return { wave, key: undefined, ok: false, detail: `unknown wave ${wave}` };
  const o = {
    region: opts.region ?? process.env.AWS_REGION ?? "eu-central-1",
    timeoutMs: opts.timeoutMs ?? 5000,
    pollMs: opts.pollMs ?? 1000,
    e2eTimeoutMs: opts.e2eTimeoutMs ?? 10_000,
    settleMs: opts.settleMs ?? 0,
  };
  try {
    if (!opts.prefix) red("no prefix");
    const detail = await checks[w.key](clients(o), opts.prefix, o);
    return { wave: w.wave, key: w.key, ok: true, detail };
  } catch (err) {
    // Red = the stack is not there yet. Anything else = the check could not look (credentials,
    // network, throttling): flagged as error, so the dashboard doesn't show it as "pending".
    if (err instanceof Red) return { wave: w.wave, key: w.key, ok: false, detail: oneLine(err.message) };
    return { wave: w.wave, key: w.key, ok: false, error: true, detail: oneLine(`${err.name}: ${err.message}`) };
  }
}

export async function runAll(opts) {
  return Promise.all(WAVES.map((w) => runCheck(w.wave, opts)));
}
