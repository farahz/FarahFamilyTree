// Puts people from a JSON file into a tree on AWS:  AWS_PROFILE=receipts node tools/import.mjs 480 people.json [--update] [--write]
// Without --write it only says what it would do. People already there are left alone, unless --update is given. Nobody is ever deleted.
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, UpdateCommand, paginateQuery } from '@aws-sdk/lib-dynamodb';
import { TREES, metaKey, personKey } from '../server/store.ts';

const [tree, path, ...flags] = process.argv.slice(2);
if (!TREES[tree] || !path) throw new Error('Usage: node tools/import.mjs <480|799> <people.json> [--update] [--write]');
const people = JSON.parse(fs.readFileSync(path, 'utf8')).map((p) => Object.fromEntries(Object.entries(p).filter(([k, v]) => v != null && !['created_by', 'updated_by'].includes(k))));
const ids = new Set(people.map((p) => p.id));
if (ids.size !== people.length || people.some((p) => !Number.isInteger(p.id) || !p.name?.trim())) throw new Error('Every person needs a name and an id of their own.');

const region = process.env.AWS_REGION ?? 'eu-central-1';
const { Stacks } = await new CloudFormationClient({ region }).send(new DescribeStacksCommand({ StackName: 'FamilyTree' }));
const TableName = Stacks[0].Outputs.find((o) => o.OutputKey === 'TableName').OutputValue;
const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));

const there = new Map();
for await (const page of paginateQuery({ client: db }, { TableName, ConsistentRead: true, KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': personKey(tree, 0).pk } })) {
  for (const { pk, sk, created_by, updated_by, ...p } of page.Items) there.set(p.id, Object.fromEntries(Object.entries(p).filter(([, v]) => v != null)));
}
const lost = people.filter((p) => p.father_id && !ids.has(p.father_id) && !there.has(p.father_id));
if (lost.length) throw new Error(`Father not found for: ${lost.map((p) => p.id)}`);
const added = people.filter((p) => !there.has(p.id));
const changed = people.filter((p) => there.has(p.id) && !isDeepStrictEqual(there.get(p.id), p));
console.log(`Tree ${tree}: ${people.length} in the file, ${there.size} on AWS. New: ${added.length}, different: ${changed.length}, only on AWS: ${[...there.keys()].filter((id) => !ids.has(id)).length}`);

if (flags.includes('--write')) {
  const todo = [...added, ...(flags.includes('--update') ? changed : [])];
  for (let i = 0; i < todo.length; i += 20) {
    await Promise.all(todo.slice(i, i + 20).map((p) => db.send(new PutCommand({
      TableName, Item: { ...personKey(tree, p.id), ...p }, ...(!there.has(p.id) && { ConditionExpression: 'attribute_not_exists(pk)' }) }))));
  }
  // New people get ids after the highest one.
  await db.send(new UpdateCommand({ TableName, Key: metaKey(tree), UpdateExpression: 'SET n = :n ADD rev :one',
    ConditionExpression: 'attribute_not_exists(n) OR n <= :n', ExpressionAttributeValues: { ':n': Math.max(...ids, ...there.keys()), ':one': 1 } }))
    .catch((e) => { if (e.name !== 'ConditionalCheckFailedException') throw e; });
  console.log(`Written: ${todo.length}`);
} else console.log('Nothing written. Add --write to do it.');
