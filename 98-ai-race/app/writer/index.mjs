import { DynamoDBClient, PutItemCommand } from "@aws-sdk/client-dynamodb";

const dynamo = new DynamoDBClient();
const { TABLE_NAME } = process.env;

export async function handler(event) {
  const now = new Date();
  await dynamo.send(new PutItemCommand({
    TableName: TABLE_NAME,
    Item: {
      id: { S: event.detail.id },
      receivedAt: { S: now.toISOString() },
      // DynamoDB TTL: items vanish about an hour later
      expiresAt: { N: String(Math.floor(now.getTime() / 1000) + 3600) },
    },
  }));
}
