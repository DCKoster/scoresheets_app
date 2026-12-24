#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { ScoresheetsClient } from './client.js';
import { createServer } from './server.js';

const DEFAULT_URL = 'https://scoresheet.dckoster.com';
const { SCORESHEETS_URL = DEFAULT_URL, SCORESHEETS_USERNAME, SCORESHEETS_CODE } = process.env;

const client = new ScoresheetsClient({ url: SCORESHEETS_URL, username: SCORESHEETS_USERNAME, code: SCORESHEETS_CODE });
await createServer(client).connect(new StdioServerTransport());
