import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mockClient } from "aws-sdk-client-mock";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { DynamoDBClient, GetItemCommand, PutItemCommand } from "@aws-sdk/client-dynamodb";

process.env.BUS_NAME = "race-tf-bus";
process.env.TABLE_NAME = "race-tf-items";
process.env.AWS_REGION = "eu-central-1";
const { handler: api } = await import("../app/api/index.mjs");
const { handler: writer } = await import("../app/writer/index.mjs");

const events = mockClient(EventBridgeClient);
const dynamo = mockClient(DynamoDBClient);
beforeEach(() => { events.reset(); dynamo.reset(); });

const body = (res) => JSON.parse(res.body);

test("POST /race puts one event and returns 202 with the id", async () => {
  events.on(PutEventsCommand).resolves({ FailedEntryCount: 0 });
  const res = await api({ routeKey: "POST /race" });
  assert.equal(res.statusCode, 202);
  const { id } = body(res);
  assert.match(id, /^[0-9a-f-]{36}$/);
  const [call] = events.commandCalls(PutEventsCommand);
  assert.deepEqual(call.args[0].input.Entries, [
    { EventBusName: "race-tf-bus", Source: "race.api", DetailType: "RaceEvent", Detail: JSON.stringify({ id }) },
  ]);
});

test("POST /race returns 502 when the entry is rejected", async () => {
  events.on(PutEventsCommand).resolves({ FailedEntryCount: 1 });
  assert.equal((await api({ routeKey: "POST /race" })).statusCode, 502);
});

test("GET /race/{id} returns the item", async () => {
  dynamo.on(GetItemCommand, { TableName: "race-tf-items", Key: { id: { S: "abc" } } })
    .resolves({ Item: { id: { S: "abc" }, receivedAt: { S: "2026-01-01T00:00:00.000Z" }, expiresAt: { N: "1" } } });
  const res = await api({ routeKey: "GET /race/{id}", pathParameters: { id: "abc" } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(body(res), { id: "abc", receivedAt: "2026-01-01T00:00:00.000Z" });
});

test("GET /race/{id} returns 404 when missing", async () => {
  dynamo.on(GetItemCommand).resolves({});
  const res = await api({ routeKey: "GET /race/{id}", pathParameters: { id: "nope" } });
  assert.equal(res.statusCode, 404);
  assert.deepEqual(body(res), { message: "not found" });
});

test("unknown route returns 404", async () => {
  assert.equal((await api({ routeKey: "DELETE /race" })).statusCode, 404);
});

test("AWS errors become 500 with the error name", async (t) => {
  t.mock.method(console, "error", () => {});
  const err = Object.assign(new Error("denied"), { name: "AccessDeniedException" });
  dynamo.on(GetItemCommand).rejects(err);
  const res = await api({ routeKey: "GET /race/{id}", pathParameters: { id: "x" } });
  assert.equal(res.statusCode, 500);
  assert.deepEqual(body(res), { message: "AccessDeniedException" });
  assert.equal(console.error.mock.callCount(), 1);
});

test("writer puts id, receivedAt and a one-hour expiresAt", async () => {
  dynamo.on(PutItemCommand).resolves({});
  const before = Math.floor(Date.now() / 1000);
  await writer({ source: "race.api", "detail-type": "RaceEvent", detail: { id: "abc" } });
  const { TableName, Item } = dynamo.commandCalls(PutItemCommand)[0].args[0].input;
  assert.equal(TableName, "race-tf-items");
  assert.equal(Item.id.S, "abc");
  assert.ok(!Number.isNaN(Date.parse(Item.receivedAt.S)));
  const ttl = Number(Item.expiresAt.N);
  assert.ok(ttl >= before + 3600 && ttl <= before + 3601);
});
