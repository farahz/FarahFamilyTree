// The API and the store against a local DynamoDB stand-in (dynalite).
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { gunzipSync } from 'node:zlib';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import dynalite from 'dynalite';
import { CreateTableCommand, DynamoDBClient, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { api } from '../server/api.ts';
import { createStore, metaKey, personKey } from '../server/store.ts';

const server = dynalite({ createTableMs: 0 });
// A named pipe instead of a network port, which can drop connections on some computers.
const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\tree-test-${process.pid}` : `${os.tmpdir()}/tree-test-${process.pid}.sock`;
await new Promise((r) => server.listen(pipe, r));
const agent = new http.Agent({ keepAlive: true });
agent.createConnection = (_options, done) => net.connect(pipe, done);
const client = new DynamoDBClient({ endpoint: 'http://database.test', requestHandler: { httpAgent: agent }, region: 'x', credentials: { accessKeyId: 'x', secretAccessKey: 'x' } });
after(() => { client.destroy(); server.close(); });
const db = DynamoDBDocumentClient.from(client);

let tables = 0;
async function setup() {
  const TableName = `table-${tables++}`;
  await client.send(new CreateTableCommand({ TableName, BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: ['pk', 'sk'].map((AttributeName) => ({ AttributeName, AttributeType: 'S' })),
    KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }] }));
  await new Promise((r) => setTimeout(r, 30));
  const put = (Item) => db.send(new PutCommand({ TableName, Item }));
  for (const [id, name, father_id] of [[1, 'سليمان', undefined], [2, 'Farah', 1], [10, 'Adib', 2]]) await put({ ...personKey('480', id), id, name, sex: 'M', father_id, updated_by: 'secret', gedcom_id: 'I1' });
  await put({ ...metaKey('480'), n: 10, rev: 0 });
  await put({ ...metaKey('799'), n: 0, rev: 0 });

  // dynalite has no transactions; this checks the version row first, then writes. `meanwhile` runs just before, as another editor would.
  const hooks = { meanwhile: null, tries: 0 };
  const store = createStore(Object.setPrototypeOf({ send: async (c) => {
    if (!(c instanceof TransactWriteCommand)) return db.send(c);
    hooks.tries++;
    const run = hooks.meanwhile; hooks.meanwhile = null; await run?.();
    const [{ Put, Delete }, { Update }] = c.input.TransactItems;
    try {
      await db.send(new UpdateCommand(Update));
      await db.send(Put ? new PutCommand(Put) : new DeleteCommand(Delete));
    } catch (e) { throw e.name === 'ConditionalCheckFailedException' ? new TransactionCanceledException({ message: 'x', $metadata: {} }) : e; }
  } }, DynamoDBDocumentClient.prototype), TableName);
  const call = async (method, path, body, { editor = 'me', headers } = {}) => {
    const res = await api(store, { rawPath: `/api/trees/${path}`, headers, body: body === undefined ? undefined : JSON.stringify(body),
      requestContext: { http: { method }, ...(editor && { authorizer: { jwt: { claims: { sub: editor } } } }) } });
    return { status: res.statusCode, res, body: JSON.parse(res.isBase64Encoded ? gunzipSync(Buffer.from(res.body, 'base64')) : res.body) };
  };
  const row = async (id) => (await db.send(new GetCommand({ TableName, Key: personKey('480', id), ConsistentRead: true }))).Item;
  return { call, hooks, row, put };
}

test('everybody can read, in order of id, without private fields', async () => {
  const { call } = await setup();
  const { status, body } = await call('GET', '480/people', undefined, { editor: null });
  assert.equal(status, 200);
  assert.deepEqual(body.map((p) => p.id), [1, 2, 10]);
  assert.deepEqual(Object.keys(body[0]).sort(), ['birth_date', 'birth_place', 'death_date', 'father_id', 'id', 'mother_name', 'name', 'name_en', 'notes', 'photo_url', 'sex']);
  assert.equal(body[0].father_id, null);
});

test('without a login nothing can be changed', async () => {
  const { call, row } = await setup();
  for (const [m, p, b] of [['POST', '480/people', { name: 'X', father_id: 1 }], ['PATCH', '480/people/10', { name: 'X' }], ['DELETE', '480/people/10']]) {
    assert.equal((await call(m, p, b, { editor: null })).status, 401);
  }
  assert.equal((await row(10)).name, 'Adib');
});

test('add, edit and delete', async () => {
  const { call, row } = await setup();
  const added = await call('POST', '480/people', { name: ' زهير ', sex: 'M', father_id: 10, notes: '', name_en: 'Zuhier' });
  assert.equal(added.status, 200);
  assert.deepEqual([added.body.id, added.body.name, added.body.father_id, added.body.notes, added.body.name_en], [11, 'زهير', 10, null, 'Zuhier']);
  assert.equal((await row(11)).created_by, 'me');
  const edited = await call('PATCH', '480/people/11', { name: 'زهير', birth_date: '1950', name_en: null });
  assert.deepEqual([edited.body.birth_date, edited.body.name_en, edited.body.father_id], ['1950', null, 10]);
  assert.equal((await row(11)).gedcom_id, undefined);
  assert.equal((await call('DELETE', '480/people/11')).status, 200);
  assert.equal((await call('GET', '480/people')).body.length, 3);
  assert.equal((await call('POST', '480/people', { name: 'Next', father_id: 10 })).body.id, 12, 'an id is never used again');
});

test('a father with children stays, and a child needs a father', async () => {
  const { call } = await setup();
  assert.deepEqual((await call('DELETE', '480/people/2')).body, { error: 'has_children' });
  assert.equal((await call('POST', '480/people', { name: 'X', father_id: 99 })).status, 404);
  assert.equal((await call('POST', '480/people', { name: 'X' })).status, 400);
  assert.equal((await call('GET', '480/people')).body.length, 3);
});

test('two editors at the same time', async () => {
  const { call, hooks } = await setup();
  hooks.meanwhile = () => call('POST', '480/people', { name: 'Child', father_id: 10 });
  assert.deepEqual((await call('DELETE', '480/people/10')).body, { error: 'has_children' });
  hooks.meanwhile = () => call('POST', '480/people', { name: 'First', father_id: 10 });
  const second = await call('POST', '480/people', { name: 'Second', father_id: 10 });
  assert.equal(second.body.id, 13);
  assert.equal((await call('GET', '480/people')).body.length, 6);
});

test('wrong requests are refused', async () => {
  const { call } = await setup();
  for (const b of [{}, { name: '' }, { name: null }, { sex: 'Q' }, { father_id: 1 }, { id: 5 }, { name_ar: 'x' }, { notes: 'x'.repeat(2001) }, null]) {
    assert.equal((await call('PATCH', '480/people/10', b)).status, 400, JSON.stringify(b)?.slice(0, 40));
  }
  assert.equal((await call('PATCH', '480/people/77', { name: 'X' })).status, 404);
  for (const p of ['481/people', 'constructor/people', '480/people/0', '480/people/1/2', '480']) assert.equal((await call('GET', p)).status, 404, p);
  assert.equal((await call('PUT', '480/people/10', { name: 'X' })).status, 404);
});

test('the trees are separate, and long answers are compressed', async () => {
  const { call, put } = await setup();
  assert.deepEqual((await call('GET', '799/people')).body, []);
  for (let id = 1; id <= 30; id++) await put({ ...personKey('799', id), id, name: 'Farah', sex: 'M' });
  const zipped = await call('GET', '799/people', undefined, { headers: { 'accept-encoding': 'br, gzip' } });
  assert.equal(zipped.res.headers['Content-Encoding'], 'gzip');
  assert.equal(zipped.body.length, 30);
  assert.equal(zipped.body[0].name_ar, null);
  assert.equal((await call('GET', '799/people')).res.isBase64Encoded, undefined);
});
