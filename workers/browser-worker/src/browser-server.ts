import { chromium } from '@playwright/test';

const server = await chromium.launchServer({ host: '127.0.0.1' });
console.log(server.wsEndpoint());
