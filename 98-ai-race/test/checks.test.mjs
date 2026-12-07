import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mockClient } from "aws-sdk-client-mock";
import { DynamoDBClient, DescribeTableCommand } from "@aws-sdk/client-dynamodb";
import { EventBridgeClient, DescribeEventBusCommand, DescribeRuleCommand, ListTargetsByRuleCommand } from "@aws-sdk/client-eventbridge";
import { LambdaClient, GetFunctionCommand } from "@aws-sdk/client-lambda";
import { ApiGatewayV2Client, GetApisCommand } from "@aws-sdk/client-apigatewayv2";
import { WAVES, runCheck, runAll } from "../checks/checks.mjs";

const dynamo = mockClient(DynamoDBClient);
const events = mockClient(EventBridgeClient);
const lambda = mockClient(LambdaClient);
const apigw = mockClient(ApiGatewayV2Client);

const opts = { prefix: "race-tf-", pollMs: 5, e2eTimeoutMs: 100 };
const ENDPOINT = "https://abc123.execute-api.eu-central-1.amazonaws.com";
const WRITER_ARN = "arn:aws:lambda:eu-central-1:166107811437:function:race-tf-writer";
const notFound = (name = "ResourceNotFoundException") => Object.assign(new Error("not found"), { name });
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// A fully deployed, healthy stack; tests break single pieces of it.
function healthy(t) {
  dynamo.on(DescribeTableCommand, { TableName: "race-tf-items" }).resolves({ Table: { TableStatus: "ACTIVE" } });
  events.on(DescribeEventBusCommand, { Name: "race-tf-bus" }).resolves({ Name: "race-tf-bus" });
  events.on(DescribeRuleCommand, { Name: "race-tf-rule", EventBusName: "race-tf-bus" })
    .resolves({ EventPattern: '{ "source": [ "race.api" ] }' });
  lambda.on(GetFunctionCommand, { FunctionName: "race-tf-api" })
    .resolves({ Configuration: { State: "Active", FunctionArn: WRITER_ARN.replace("writer", "api") } });
  lambda.on(GetFunctionCommand, { FunctionName: "race-tf-writer" })
    .resolves({ Configuration: { State: "Active", FunctionArn: WRITER_ARN } });
  events.on(ListTargetsByRuleCommand).resolves({ Targets: [{ Id: "writer", Arn: WRITER_ARN }] });
  apigw.on(GetApisCommand).resolves({ Items: [{ Name: "race-tf-api", ApiEndpoint: ENDPOINT }] });
  const items = new Set();
  const fetch = t.mock.method(globalThis, "fetch", async (url, { method }) => {
    if (method === "POST" && url === `${ENDPOINT}/race`) { items.add("id-1"); return json(202, { id: "id-1" }); }
    const id = url.split("/race/")[1];
    return items.has(id) ? json(200, { id, receivedAt: "now" }) : json(404, { message: "not found" });
  });
  return { fetch, items };
}

beforeEach(() => { dynamo.reset(); events.reset(); lambda.reset(); apigw.reset(); });

test("WAVES matches the contract", () => {
  assert.deepEqual(WAVES.map((w) => w.key), ["table", "bus", "lambda", "api", "e2e"]);
});

test("runAll is green on a healthy stack, ordered by wave", async (t) => {
  healthy(t);
  const results = await runAll(opts);
  assert.deepEqual(results.map((r) => [r.wave, r.key, r.ok]), WAVES.map((w) => [w.wave, w.key, true]));
  assert.equal(results[0].detail, "table race-tf-items ACTIVE");
});

test("table: missing and not yet active", async (t) => {
  healthy(t);
  dynamo.on(DescribeTableCommand).rejects(notFound());
  assert.deepEqual(await runCheck(1, opts), { wave: 1, key: "table", ok: false, detail: "table race-tf-items missing" });
  dynamo.on(DescribeTableCommand).resolves({ Table: { TableStatus: "CREATING" } });
  assert.equal((await runCheck(1, opts)).detail, "table race-tf-items CREATING");
});

test("bus: missing bus, missing rule, wrong pattern", async (t) => {
  healthy(t);
  events.on(DescribeEventBusCommand).rejectsOnce(notFound());
  assert.equal((await runCheck(2, opts)).detail, "bus race-tf-bus missing");
  events.on(DescribeRuleCommand).rejectsOnce(notFound());
  assert.equal((await runCheck(2, opts)).detail, "rule race-tf-rule missing");
  events.on(DescribeRuleCommand).resolves({ EventPattern: '{"source":["race.other"]}' });
  const r = await runCheck(2, opts);
  assert.equal(r.ok, false);
  assert.match(r.detail, /pattern/);
});

test("lambda: missing function, inactive function, missing target", async (t) => {
  healthy(t);
  lambda.on(GetFunctionCommand, { FunctionName: "race-tf-writer" }).rejects(notFound());
  assert.equal((await runCheck(3, opts)).detail, "function race-tf-writer missing");
  lambda.reset();
  lambda.on(GetFunctionCommand).resolves({ Configuration: { State: "Pending" } });
  assert.equal((await runCheck(3, opts)).detail, "function race-tf-api Pending");
  lambda.reset();
  lambda.on(GetFunctionCommand).resolves({ Configuration: { State: "Active", FunctionArn: WRITER_ARN } });
  events.on(ListTargetsByRuleCommand).resolves({ Targets: [{ Id: "x", Arn: "arn:other" }] });
  assert.equal((await runCheck(3, opts)).detail, "rule race-tf-rule has no target race-tf-writer");
});

test("lambda: follows ListTargetsByRule pages", async (t) => {
  healthy(t);
  events.on(ListTargetsByRuleCommand)
    .resolvesOnce({ Targets: [{ Id: "x", Arn: "arn:other" }], NextToken: "n" })
    .resolvesOnce({ Targets: [{ Id: "writer", Arn: WRITER_ARN }] });
  assert.equal((await runCheck(3, opts)).ok, true);
});

test("api: paginates GetApis and posts to the returned endpoint", async (t) => {
  const { fetch } = healthy(t);
  apigw.on(GetApisCommand)
    .resolvesOnce({ Items: [{ Name: "race-pulumi-api", ApiEndpoint: "https://other" }], NextToken: "n" })
    .resolvesOnce({ Items: [{ Name: "race-tf-api", ApiEndpoint: ENDPOINT }] });
  const r = await runCheck(4, opts);
  assert.equal(r.ok, true, r.detail);
  assert.equal(apigw.commandCalls(GetApisCommand)[1].args[0].input.NextToken, "n");
  assert.equal(fetch.mock.calls[0].arguments[0], `${ENDPOINT}/race`);
  assert.ok(fetch.mock.calls[0].arguments[1].signal instanceof AbortSignal);
});

test("api: missing api and non-2xx", async (t) => {
  const { fetch } = healthy(t);
  apigw.on(GetApisCommand).resolves({ Items: [] });
  assert.equal((await runCheck(4, opts)).detail, "api race-tf-api missing");
  apigw.on(GetApisCommand).resolves({ Items: [{ Name: "race-tf-api", ApiEndpoint: ENDPOINT }] });
  fetch.mock.mockImplementation(async () => json(500, { message: "Internal Server Error" }));
  assert.equal((await runCheck(4, opts)).detail, "POST /race → 500");
});

test("api: network errors become red, not exceptions", async (t) => {
  const { fetch } = healthy(t);
  fetch.mock.mockImplementation(async () => { throw new TypeError("fetch failed"); });
  assert.deepEqual(await runCheck(4, opts), { wave: 4, key: "api", ok: false, detail: "TypeError: fetch failed" });
});

test("e2e: green once the item shows up", async (t) => {
  const { fetch, items } = healthy(t);
  let gets = 0;
  fetch.mock.mockImplementation(async (url, { method }) => {
    if (method === "POST") return json(202, { id: "id-2" });
    return ++gets < 3 ? json(404, {}) : json(200, { id: "id-2" });
  });
  const r = await runCheck(5, opts);
  assert.equal(r.ok, true, r.detail);
  assert.match(r.detail, /^item id-2 after/);
  assert.equal(gets, 3);
  assert.equal(items.size, 0);
});

test("e2e: red when the item never arrives or POST has no id", async (t) => {
  const { fetch } = healthy(t);
  fetch.mock.mockImplementation(async (url, { method }) => (method === "POST" ? json(202, { id: "id-3" }) : json(404, {})));
  const r = await runCheck(5, opts);
  assert.equal(r.ok, false);
  assert.match(r.detail, /item id-3 not found after 0.1 s \(last GET 404\)/);
  fetch.mock.mockImplementation(async () => json(502, { message: "event rejected" }));
  assert.equal((await runCheck(5, opts)).detail, "POST /race → 502, no id");
});

test("never throws: SDK errors, bad wave, missing prefix", async (t) => {
  healthy(t);
  dynamo.on(DescribeTableCommand).rejects(Object.assign(new Error("not authorized\nsecond line"), { name: "AccessDeniedException" }));
  assert.equal((await runCheck(1, opts)).detail, "AccessDeniedException: not authorized");
  assert.equal((await runCheck(9, opts)).ok, false);
  assert.equal((await runCheck(1, {})).detail, "no prefix");
});

test("expired credentials are flagged as error, a missing resource is not", async (t) => {
  healthy(t);
  dynamo.on(DescribeTableCommand).rejects(Object.assign(new Error("The security token included in the request is expired"), { name: "ExpiredTokenException" }));
  assert.deepEqual(await runCheck(1, opts), {
    wave: 1, key: "table", ok: false, error: true,
    detail: "ExpiredTokenException: The security token included in the request is expired",
  });
  dynamo.on(DescribeTableCommand).rejects(notFound());
  assert.equal((await runCheck(1, opts)).error, undefined);
});
