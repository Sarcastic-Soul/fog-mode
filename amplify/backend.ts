import { defineBackend } from "@aws-amplify/backend";
import { Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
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

// Raw NTES recordings for replay mode. Private.
const recordings = new s3.Bucket(stack, "Recordings", {
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
  enforceSSL: true,
  encryption: s3.BucketEncryption.S3_MANAGED,
  lifecycleRules: [{ expiration: Duration.days(30) }],
  removalPolicy: RemovalPolicy.DESTROY,
  autoDeleteObjects: true,
});
recordings.grantReadWrite(fn);

// Email alerts. Each subscription is filtered to one trip.
const topic = new sns.Topic(stack, "AlertTopic", { displayName: "Fog Mode" });
topic.grantPublish(fn);
fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["sns:Subscribe"], resources: [topic.topicArn] }));

// Role EventBridge Scheduler uses to call the function for each watched trip.
const schedulerRole = new iam.Role(stack, "TripSchedulerRole", {
  assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
});
schedulerRole.addToPolicy(new iam.PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [fn.functionArn] }));
fn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ["scheduler:CreateSchedule", "scheduler:DeleteSchedule"],
    resources: [`arn:aws:scheduler:${stack.region}:${stack.account}:schedule/default/fog-*`],
  }),
);
fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["iam:PassRole"], resources: [schedulerRole.roleArn] }));

backend.fogEngine.addEnvironment("CACHE_TABLE", cache.tableName);
backend.fogEngine.addEnvironment("REC_BUCKET", recordings.bucketName);
backend.fogEngine.addEnvironment("ALERT_TOPIC_ARN", topic.topicArn);
backend.fogEngine.addEnvironment("SCHEDULER_ROLE_ARN", schedulerRole.roleArn);
