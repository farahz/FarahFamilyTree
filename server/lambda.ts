// Connects api.ts to AWS.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { api } from './api.ts';
import { createStore } from './store.ts';

const store = createStore(DynamoDBDocumentClient.from(new DynamoDBClient({})), process.env.TABLE!);
export const handler = (event: APIGatewayProxyEventV2WithJWTAuthorizer) => api(store, event);
