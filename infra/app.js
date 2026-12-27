import fs from 'node:fs';
import { App } from 'aws-cdk-lib';
import { TreeStack } from './stack.js';

const path = new URL('../deploy.config.json', import.meta.url);
if (!fs.existsSync(path)) throw new Error('Copy deploy.config.example.json to deploy.config.json and fill it in.');
const { region = 'eu-central-1', ...settings } = JSON.parse(fs.readFileSync(path, 'utf8'));
if (settings.editors?.some((u) => !/^\S+@\S+\.\S+$/.test(u) || u.endsWith('@example.com'))) {
  throw new Error('deploy.config.json: "editors" needs the real email addresses of the people who may change the tree.');
}
new TreeStack(new App(), 'FamilyTree', { ...settings, env: { region, account: process.env.CDK_DEFAULT_ACCOUNT } });
