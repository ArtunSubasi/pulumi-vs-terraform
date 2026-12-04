import { randomUUID } from "node:crypto";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { DynamoDBClient, GetItemCommand } from "@aws-sdk/client-dynamodb";

const events = new EventBridgeClient();
const dynamo = new DynamoDBClient();
const { BUS_NAME, TABLE_NAME } = process.env;

const reply = (statusCode, body) => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

async function startRace() {
  const id = randomUUID();
  const { FailedEntryCount } = await events.send(new PutEventsCommand({
    Entries: [{ EventBusName: BUS_NAME, Source: "race.api", DetailType: "RaceEvent", Detail: JSON.stringify({ id }) }],
  }));
  return FailedEntryCount > 0 ? reply(502, { message: "event rejected" }) : reply(202, { id });
}

async function getRace(id) {
  const { Item } = await dynamo.send(new GetItemCommand({ TableName: TABLE_NAME, Key: { id: { S: id } } }));
  if (!Item) return reply(404, { message: "not found" });
  return reply(200, { id: Item.id.S, receivedAt: Item.receivedAt?.S });
}

export async function handler(event) {
  try {
    switch (event.routeKey) {
      case "POST /race": return await startRace();
      case "GET /race/{id}": return await getRace(event.pathParameters.id);
      default: return reply(404, { message: "not found" });
    }
  } catch (err) {
    console.error(err);
    return reply(500, { message: err.name });
  }
}
