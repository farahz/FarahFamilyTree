// The people of every tree in one DynamoDB table: pk `tree#480`, sk the padded id.
// Each tree also has a `meta` row: `n` is the last id given out, `rev` goes up whenever somebody is added or deleted.
import { ConditionalCheckFailedException, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { TransactWriteCommand, GetCommand, UpdateCommand, paginateQuery, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

export class AppError extends Error {
  status: number;
  constructor(code: string, status = 400) { super(code); this.status = status; }
}

/** Every tree, and the column for the name in its other language. */
export const TREES: Record<string, string> = { 480: 'name_en', 799: 'name_ar' };
const FIELDS = ['id', 'name', 'sex', 'father_id', 'mother_name', 'birth_date', 'death_date', 'birth_place', 'notes', 'photo_url'];

export type Row = Record<string, string | number | null | undefined>;
export type Store = ReturnType<typeof createStore>;
export const personKey = (tree: string, id: number) => ({ pk: `tree#${tree}`, sk: String(id).padStart(12, '0') });
export const metaKey = (tree: string) => ({ pk: 'meta', sk: tree });

export function createStore(db: DynamoDBDocumentClient, TableName: string, now = () => new Date().toISOString()) {
  // Only these fields leave the server: who edited a person, for example, stays private.
  const view = (tree: string, row: Record<string, unknown>) =>
    Object.fromEntries([...FIELDS, TREES[tree]].map((f) => [f, row[f] ?? null])) as Row & { id: number; father_id: number | null };

  async function people(tree: string, ConsistentRead = false) {
    const rows = [];
    for await (const page of paginateQuery({ client: db }, { TableName, ConsistentRead, KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': personKey(tree, 0).pk } })) {
      for (const r of page.Items ?? []) rows.push(view(tree, r));
    }
    return rows;
  }
  async function meta(tree: string): Promise<{ n: number; rev: number }> {
    const { Item } = await db.send(new GetCommand({ TableName, Key: metaKey(tree), ConsistentRead: true }));
    if (!Item) throw new AppError('not_found', 404);
    return Item as never;
  }
  /** Runs a change to who is in the tree. It starts again if somebody else changed that in between, so a father can't be deleted while a child is added. */
  async function reshape<T>(tree: string, plan: (m: { n: number }) => Promise<{ result: T; n: number; write: object }>): Promise<T> {
    for (let i = 0; i < 5; i++) {
      const m = await meta(tree);
      const { result, n, write } = await plan(m);
      try {
        await db.send(new TransactWriteCommand({ TransactItems: [write, { Update: {
          TableName, Key: metaKey(tree), UpdateExpression: 'SET n = :n, rev = :next', ConditionExpression: 'rev = :rev', ExpressionAttributeValues: { ':n': n, ':next': m.rev + 1, ':rev': m.rev },
        } }] }));
        return result;
      } catch (e) { if (!(e instanceof TransactionCanceledException)) throw e; }
    }
    throw new AppError('busy', 409);
  }

  return {
    people,
    add: (tree: string, fields: Row & { father_id: number }, by: string) => reshape(tree, async ({ n }) => {
      const father = await db.send(new GetCommand({ TableName, Key: personKey(tree, fields.father_id), ConsistentRead: true }));
      if (!father.Item) throw new AppError('not_found', 404);
      const at = now(), row = { ...fields, id: n + 1, created_at: at, updated_at: at, created_by: by, updated_by: by };
      return { result: view(tree, row), n: n + 1, write: { Put: { TableName, Item: { ...personKey(tree, row.id), ...row }, ConditionExpression: 'attribute_not_exists(pk)' } } };
    }),
    async edit(tree: string, id: number, fields: Row, by: string) {
      const set = Object.entries({ ...fields, updated_at: now(), updated_by: by });
      try {
        const r = await db.send(new UpdateCommand({
          TableName, Key: personKey(tree, id), ConditionExpression: 'attribute_exists(pk)', ReturnValues: 'ALL_NEW',
          UpdateExpression: `SET ${set.map((_, i) => `#f${i} = :v${i}`).join(', ')}`,
          ExpressionAttributeNames: Object.fromEntries(set.map(([k], i) => [`#f${i}`, k])),
          ExpressionAttributeValues: Object.fromEntries(set.map(([, v], i) => [`:v${i}`, v])),
        }));
        return view(tree, r.Attributes!);
      } catch (e) {
        if (e instanceof ConditionalCheckFailedException) throw new AppError('not_found', 404);
        throw e;
      }
    },
    remove: (tree: string, id: number) => reshape(tree, async ({ n }) => {
      const all = await people(tree, true);
      if (!all.some((p) => p.id === id)) throw new AppError('not_found', 404);
      if (all.some((p) => p.father_id === id)) throw new AppError('has_children', 409);
      return { result: {}, n, write: { Delete: { TableName, Key: personKey(tree, id), ConditionExpression: 'attribute_exists(pk)' } } };
    }),
  };
}
