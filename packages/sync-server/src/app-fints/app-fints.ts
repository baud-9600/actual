import createDebug from 'debug';
import express from 'express';
import type { Request, Response } from 'express';

import { isAdmin } from '#account-db';
import { SecretName, secretsService } from '#services/secrets-service';
import { handleError } from '#app-gocardless/util/handle-error';
import { requestLoggerMiddleware, validateSessionMiddleware } from '#util/middlewares';

import {
  FintsError,
  FintsService,
  type FintsCredentials,
} from './services/fints-service';

const debug = createDebug('actual:fints:app');

const app = express();
export { app as handlers };
app.use(requestLoggerMiddleware);
app.use(express.json());

/**
 * One process-wide service instance: FinTS keeps the TAN challenge and the
 * system id in memory, and both belong to the configured access, not to a
 * single HTTP request.
 */
let service: FintsService | null = null;

function getService(): FintsService {
  if (service) {
    return service;
  }
  const stored = secretsService.get(SecretName.fints_credentials);
  if (!stored) {
    throw new FintsError('FinTS is not configured');
  }
  service = new FintsService(JSON.parse(stored) as FintsCredentials);
  return service;
}

function fail(res: Response, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  debug('request failed: %s', message);
  res.send({ status: 'error', reason: message });
}

app.post(
  '/status',
  handleError(async (req: Request, res: Response) => {
    res.send({
      status: 'ok',
      data: { configured: secretsService.get(SecretName.fints_credentials) != null },
    });
  }),
);

app.post(
  '/configure',
  handleError(async (req: Request, res: Response) => {
    if (!isAdmin(res.locals.user_id)) {
      res.status(403).send({ status: 'error', reason: 'forbidden' });
      return;
    }

    const credentials = req.body?.credentials as FintsCredentials | undefined;
    if (
      !credentials?.bankUrl ||
      !credentials?.bankId ||
      !credentials?.userId ||
      !credentials?.pin ||
      !credentials?.productId
    ) {
      res.send({ status: 'error', reason: 'incomplete credentials' });
      return;
    }

    try {
      // A real dialog proves the credentials before they are stored.
      const candidate = new FintsService(credentials);
      await candidate.accounts();
      service = candidate;
      secretsService.set(
        SecretName.fints_credentials,
        JSON.stringify(credentials),
      );
      res.send({ status: 'ok', data: { configured: true } });
    } catch (error) {
      fail(res, error);
    }
  }),
);

const bankSync = express.Router();
bankSync.use(validateSessionMiddleware);
app.use(bankSync);

bankSync.post(
  '/accounts',
  handleError(async (req: Request, res: Response) => {
    try {
      res.send({ status: 'ok', data: { accounts: await getService().accounts() } });
    } catch (error) {
      fail(res, error);
    }
  }),
);

bankSync.post(
  '/transactions',
  handleError(async (req: Request, res: Response) => {
    const { accountUid, startDate } = req.body ?? {};
    if (!accountUid || !startDate) {
      res.send({ status: 'error', reason: 'missing accountUid or startDate' });
      return;
    }

    try {
      const endDate = new Date().toISOString().slice(0, 10);
      const result = await getService().transactions(accountUid, startDate, endDate);
      res.send({ status: 'ok', data: result });
    } catch (error) {
      fail(res, error);
    }
  }),
);

bankSync.post(
  '/tan',
  handleError(async (req: Request, res: Response) => {
    const { tanReference, tan } = req.body ?? {};
    if (!tanReference) {
      res.send({ status: 'error', reason: 'missing tanReference' });
      return;
    }

    try {
      const result = await getService().submitTan(tanReference, String(tan ?? ''));
      res.send({ status: 'ok', data: result });
    } catch (error) {
      fail(res, error);
    }
  }),
);
