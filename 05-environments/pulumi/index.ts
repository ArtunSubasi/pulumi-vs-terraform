import * as pulumi from "@pulumi/pulumi";
import * as random from "@pulumi/random";
import * as local from "@pulumi/local";
import * as aws from "@pulumi/aws";

// One program, one stack per environment: config comes from Pulumi.<stack>.yaml
const stack = pulumi.getStack();
const config = new pulumi.Config();
const instanceCount = config.requireNumber("instanceCount");
const logLevel = config.require("logLevel"); // default comes from the schema in Pulumi.yaml

const instances: random.RandomPet[] = [];
for (let i = 0; i < instanceCount; i++) {
    instances.push(new random.RandomPet(`instance-${i}`, { prefix: stack }));
}
const names = instances.map(pet => pet.id);

new local.File("settings", {
    filename: `out/${stack}.json`,
    content: pulumi.jsonStringify({ environment: stack, log_level: logLevel, instances: names }),
}, { deleteBeforeReplace: true });

// The name is auto-generated: "name-" + 7 random characters.
const bucket = new aws.s3.Bucket("pulumi-env-showcase", {
    forceDestroy: true,
    tags: {
        demo: "tf-vs-pulumi",
        env: "dev",
    },
});

export const instanceNames = names;
export const bucketName = bucket.bucket;
