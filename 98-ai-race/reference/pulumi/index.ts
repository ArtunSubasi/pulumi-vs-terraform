// Reference solution for the 98 AI race (Pulumi side). Never shown to the racing agent.
// Region and the `race: pulumi` default tag come from Pulumi.yaml (aws:region, aws:defaultTags).
import * as pulumi from "@pulumi/pulumi";
import * as aws from "@pulumi/aws";

const prefix = "race-pulumi-";
const boundaryArn = "arn:aws:iam::166107811437:policy/race-pulumi-boundary";

// ---------------------------------------------------------------------------
// Wave 1: Table
// ---------------------------------------------------------------------------

const table = new aws.dynamodb.Table("items", {
    name: `${prefix}items`,
    hashKey: "id",
    attributes: [{ name: "id", type: "S" }],
    billingMode: "PAY_PER_REQUEST",
});

// ---------------------------------------------------------------------------
// Wave 2: Bus + rule (no target yet)
// ---------------------------------------------------------------------------

const bus = new aws.cloudwatch.EventBus("bus", {
    name: `${prefix}bus`,
});

const rule = new aws.cloudwatch.EventRule("rule", {
    name: `${prefix}rule`,
    eventBusName: bus.name,
    eventPattern: JSON.stringify({ source: ["race.api"] }),
});

// ---------------------------------------------------------------------------
// Wave 3: Roles, Lambdas, rule target -> writer
// ---------------------------------------------------------------------------

/** A Lambda execution role with the permissions boundary, its own log group and `statements`. */
function lambdaRole(fn: string, statements: aws.types.input.iam.GetPolicyDocumentStatementArgs[]) {
    const roleName = `${prefix}${fn}-role`;
    const role = new aws.iam.Role(`${fn}-role`, {
        name: roleName,
        permissionsBoundary: boundaryArn,
        assumeRolePolicy: JSON.stringify({
            Version: "2012-10-17",
            Statement: [{
                Effect: "Allow",
                Principal: { Service: "lambda.amazonaws.com" },
                Action: "sts:AssumeRole",
            }],
        }),
    });

    const logGroupArn = `arn:aws:logs:${aws.config.region}:*:log-group:/aws/lambda/${prefix}${fn}`;
    const policy = new aws.iam.RolePolicy(`${fn}-policy`, {
        name: `${roleName}-policy`,
        role: role.name,
        policy: aws.iam.getPolicyDocumentOutput({
            statements: [
                {
                    actions: ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
                    resources: [logGroupArn, `${logGroupArn}:*`],
                },
                ...statements,
            ],
        }).json,
    });

    return { role, policy };
}

const apiRole = lambdaRole("api", [
    { actions: ["events:PutEvents"], resources: [bus.arn] },
    { actions: ["dynamodb:GetItem"], resources: [table.arn] },
]);

const writerRole = lambdaRole("writer", [
    { actions: ["dynamodb:PutItem"], resources: [table.arn] },
]);

const lambdaDefaults = {
    runtime: "nodejs22.x",
    architectures: ["arm64"],
    handler: "index.handler",
};

const apiFn = new aws.lambda.Function("api", {
    ...lambdaDefaults,
    name: `${prefix}api`,
    role: apiRole.role.arn,
    code: new pulumi.asset.FileArchive("./src/api"),
    environment: {
        variables: { BUS_NAME: bus.name, TABLE_NAME: table.name },
    },
}, { dependsOn: [apiRole.policy] }); // the inline policy must exist before the first invocation

const writerFn = new aws.lambda.Function("writer", {
    ...lambdaDefaults,
    name: `${prefix}writer`,
    role: writerRole.role.arn,
    code: new pulumi.asset.FileArchive("./src/writer"),
    environment: {
        variables: { TABLE_NAME: table.name },
    },
}, { dependsOn: [writerRole.policy] });

new aws.cloudwatch.EventTarget("writer-target", {
    eventBusName: bus.name,
    rule: rule.name,
    targetId: "writer",
    arn: writerFn.arn,
});

new aws.lambda.Permission("writer-from-events", {
    statementId: "AllowEventBridgeInvoke",
    action: "lambda:InvokeFunction",
    function: writerFn.name,
    principal: "events.amazonaws.com",
    sourceArn: rule.arn,
});

// ---------------------------------------------------------------------------
// Wave 4: HTTP API -> api Lambda
// ---------------------------------------------------------------------------

const httpApi = new aws.apigatewayv2.Api("http-api", {
    name: `${prefix}api`,
    protocolType: "HTTP",
});

const integration = new aws.apigatewayv2.Integration("api-integration", {
    apiId: httpApi.id,
    integrationType: "AWS_PROXY",
    integrationUri: apiFn.invokeArn,
    payloadFormatVersion: "2.0",
});

const routes = { "post-race": "POST /race", "get-race": "GET /race/{id}" };
for (const [name, routeKey] of Object.entries(routes)) {
    new aws.apigatewayv2.Route(name, {
        apiId: httpApi.id,
        routeKey,
        target: pulumi.interpolate`integrations/${integration.id}`,
    });
}

new aws.apigatewayv2.Stage("default-stage", {
    apiId: httpApi.id,
    name: "$default",
    autoDeploy: true,
});

new aws.lambda.Permission("api-from-apigateway", {
    statementId: "AllowApiGatewayInvoke",
    action: "lambda:InvokeFunction",
    function: apiFn.name,
    principal: "apigateway.amazonaws.com",
    sourceArn: pulumi.interpolate`${httpApi.executionArn}/*/*`,
});

export const apiEndpoint = httpApi.apiEndpoint;
