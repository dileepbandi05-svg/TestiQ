import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { Live } from './automation/live.js';
import { requestId } from './common/http.js';
import { CONFIG, type AppConfig } from './config.js';

const app = await NestFactory.create<NestExpressApplication>(AppModule);
app.set('trust proxy', 1); // exactly one proxy (nginx) sits in front
app.use(requestId, helmet());
app.setGlobalPrefix('api/v1');
app.enableShutdownHooks();

const document = SwaggerModule.createDocument(app, new DocumentBuilder()
  .setTitle('TestiQ API').setVersion('1').addBearerAuth().build());
SwaggerModule.setup('api/docs', app, document, { jsonDocumentUrl: 'api/openapi.json' });

app.useBodyParser('json', { limit: '8mb' }); // scripts, runner reports and scans
app.get(Live).attach(app.getHttpServer());
await app.listen(app.get<AppConfig>(CONFIG).port, '0.0.0.0');
