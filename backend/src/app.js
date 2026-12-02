import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import passport from 'passport';
import cookieParser from 'cookie-parser';

import { configurePassport } from './middleware/auth.js';
import { redactText } from './utils/redact.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import apiRoutes from './routes/index.js';
import connectRouter from './routes/connect.js';
import fileProxyRouter from './routes/fileProxy.js';
import openapiRouter from './routes/openapi.js';

const app = express();

// Trust the ingress reverse-proxy so req.protocol / req.hostname reflect
// the external X-Forwarded-Proto / X-Forwarded-Host headers.
app.set('trust proxy', true);

app.use(helmet());
// The inventory import (a phone's standalone inventory) is larger than the
// default 100 kB; its route parses its own body with a higher limit.
const jsonBody = express.json();
app.use((req, res, next) => (req.path === '/api/v1/inventory/import' ? next() : jsonBody(req, res, next)));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
// Some browser endpoints take the JWT as ?token=; keep it out of the request log.
morgan.token('url', (req) => redactText(req.originalUrl || req.url));
app.use(morgan('dev', { skip: (req) => req.path === '/health' }));

configurePassport(passport);
app.use(passport.initialize());

app.use('/api/v1', apiRoutes);
app.use('/p', connectRouter);
// Encrypted print-file download proxy (printer fetches /f/{iv}/raw from us).
app.use('/f', fileProxyRouter);

app.get('/health', (_req, res) => res.json({ status: 'ok' }));
app.get('/api/version', (_req, res) => res.json({ version: process.env.APP_VERSION || 'dev' }));
// OpenAPI document (backend/openapi.yaml). Public and DB-free.
app.use('/api', openapiRouter);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
