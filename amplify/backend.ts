import { defineBackend } from "@aws-amplify/backend";
import { Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as location from "aws-cdk-lib/aws-location";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as sns from "aws-cdk-lib/aws-sns";
import { data } from "./data/resource";
import { fogEngine } from "./functions/fog-engine/resource";

const backend = defineBackend({ data, fogEngine });

const fn = backend.fogEngine.resources.lambda;
// Same stack as the function (the data stack) to avoid cross-stack cycles.
const stack = Stack.of(fn);

// Cache of NTES responses (TTL'd), so we stay gentle with NTES.
const cache = new dynamodb.Table(stack, "NtesCache", {
  partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
  billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
  timeToLiveAttribute: "expiresAt",
  removalPolicy: RemovalPolicy.DESTROY,
});
cache.grantReadWriteData(fn);

// Raw NTES and airport-weather recordings for replay mode. Private. Kept a year so the
// replays still work while the hackathon is judged.
const recordings = new s3.Bucket(stack, "Recordings", {
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
  enforceSSL: true,
  encryption: s3.BucketEncryption.S3_MANAGED,
  lifecycleRules: [{ expiration: Duration.days(365) }],
  removalPolicy: RemovalPolicy.DESTROY,
  autoDeleteObjects: true,
});
recordings.grantRead(fn);
recordings.grantPut(fn);

// Email alerts. Each subscription is filtered to one trip.
const topic = new sns.Topic(stack, "AlertTopic", { displayName: "Fog Mode" });
topic.grantPublish(fn);
fn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ["sns:Subscribe"],
    resources: [topic.topicArn],
    conditions: { StringEquals: { "sns:Protocol": "email" } },
  }),
);

// Role EventBridge Scheduler uses to call the function for each watched trip.
const schedulerRole = new iam.Role(stack, "TripSchedulerRole", {
  assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com", {
    conditions: { StringEquals: { "aws:SourceAccount": stack.account } },
  }),
});
schedulerRole.addToPolicy(new iam.PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [fn.functionArn] }));
fn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ["scheduler:CreateSchedule", "scheduler:DeleteSchedule"],
    resources: [`arn:aws:scheduler:${stack.region}:${stack.account}:schedule/default/fog-*`],
  }),
);
// Counting active trips (a cap against abuse of the public API). ListSchedules can't be scoped.
fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["scheduler:ListSchedules"], resources: ["*"] }));
// The first check hands its advice to a second, async run of the same function (name pattern,
// not fn.functionArn, to avoid a dependency loop between the function and its own role).
fn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ["lambda:InvokeFunction"],
    resources: [`arn:aws:lambda:${stack.region}:${stack.account}:function:amplify-fogmode-*-fogengine*`],
  }),
);
// "What should I do?" advice: Kimi K3 on Amazon Bedrock, India inference profile only.
fn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ["bedrock:InvokeModel"],
    resources: [
      `arn:aws:bedrock:${stack.region}:${stack.account}:inference-profile/in.moonshotai.kimi-k3`,
      "arn:aws:bedrock:ap-south-1::foundation-model/moonshotai.kimi-k3",
      "arn:aws:bedrock:ap-south-2::foundation-model/moonshotai.kimi-k3",
    ],
  }),
);
fn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ["iam:PassRole"],
    resources: [schedulerRole.roleArn],
    conditions: { StringEquals: { "iam:PassedToService": "scheduler.amazonaws.com" } },
  }),
);

// Old trips expire on their own (the Lambda sets "ttl", epoch seconds).
backend.data.resources.cfnResources.amplifyDynamoDbTables["Trip"].timeToLiveAttribute = {
  attributeName: "ttl",
  enabled: true,
};

backend.fogEngine.addEnvironment("CACHE_TABLE", cache.tableName);
backend.fogEngine.addEnvironment("REC_BUCKET", recordings.bucketName);
backend.fogEngine.addEnvironment("ALERT_TOPIC_ARN", topic.topicArn);
backend.fogEngine.addEnvironment("SCHEDULER_ROLE_ARN", schedulerRole.roleArn);

// Map tiles for the fog map (Amazon Location Service). The key is public by design, so it
// can only fetch map tiles, only from this site's pages. Value: `aws location describe-key`.
new location.CfnAPIKey(stack, "MapKey", {
  keyName: "fog-mode-map",
  description: "Fog Mode map tiles (browser)",
  noExpiry: true,
  restrictions: {
    allowActions: ["geo-maps:GetTile", "geo-maps:GetStaticMap"],
    allowResources: [`arn:aws:geo-maps:${stack.region}::provider/default`],
    allowReferers: ["https://main.ddw1ldnllfxj1.amplifyapp.com/*", "http://localhost:5173/*", "http://localhost:4173/*"],
  },
});
