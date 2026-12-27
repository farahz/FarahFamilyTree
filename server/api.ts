// The site's API, without any AWS setup code, so tests can run it. Everybody can read; only signed-in editors can change.
//   GET /api/trees/480/people      POST the same: add      PATCH and DELETE /api/trees/480/people/12
import { gzipSync } from 'node:zlib';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { z } from 'zod';
import { AppError, TREES, type Row, type Store } from './store.ts';

const text = (max: number) => z.string().trim().max(max).nullable().transform((s) => s || null);
const name = z.string().trim().min(1).max(80);
const fields = {
  name, sex: z.enum(['M', 'F', 'U']), mother_name: text(80), birth_date: text(40), death_date: text(40), birth_place: text(80), notes: text(2000),
};
const id = z.number().int().positive();
const bodies = Object.fromEntries(Object.entries(TREES).map(([tree, other]) => {
  const all = z.strictObject({ ...fields, [other]: text(80) }).partial();
  return [tree, { edit: all.refine((b) => Object.keys(b).length > 0), add: all.extend({ name, father_id: id }) }];
}));

async function route(store: Store, method: string, path: string, body: () => unknown, editor?: string): Promise<unknown> {
  const m = /^\/api\/trees\/(\w+)\/people(?:\/([1-9]\d{0,8}))?$/.exec(path);
  if (!m || !Object.hasOwn(TREES, m[1])) throw new AppError('not_found', 404);
  const tree = m[1], person = m[2] && Number(m[2]);
  if (method === 'GET' && !person) return store.people(tree);
  if (!editor) throw new AppError('signed_out', 401);
  if (method === 'POST' && !person) return store.add(tree, { sex: 'U', ...bodies[tree].add.parse(body()) } as Row & { father_id: number }, editor);
  if (method === 'PATCH' && person) return store.edit(tree, person, bodies[tree].edit.parse(body()) as Row, editor);
  if (method === 'DELETE' && person) return store.remove(tree, person);
  throw new AppError('not_found', 404);
}

export async function api(store: Store, event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  const answer = (statusCode: number, data: unknown): APIGatewayProxyStructuredResultV2 => {
    const json = JSON.stringify(data), headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
    if (json.length < 2000 || !/\bgzip\b/.test(event.headers?.['accept-encoding'] ?? '')) return { statusCode, headers, body: json };
    return { statusCode, headers: { ...headers, 'Content-Encoding': 'gzip' }, body: gzipSync(json).toString('base64'), isBase64Encoded: true };
  };
  try {
    const { method } = event.requestContext.http, claims = event.requestContext.authorizer?.jwt?.claims;
    const body = () => JSON.parse((event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString() : event.body) || 'null');
    return answer(200, await route(store, method, event.rawPath, body, claims?.sub ? String(claims.sub) : undefined));
  } catch (e) {
    if (e instanceof AppError) return answer(e.status, { error: e.message });
    if (e instanceof z.ZodError || e instanceof SyntaxError) return answer(400, { error: 'bad_request' });
    console.error(e);
    return answer(500, { error: 'internal' });
  }
}
