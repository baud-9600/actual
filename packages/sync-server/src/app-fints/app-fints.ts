import createDebug from 'debug';
import express from 'express';
import type { Request, Response } from 'express';

import { isAdmin } from '#account-db';
import { handleError } from '#app-gocardless/util/handle-error';
import { SecretName, secretsService } from '#services/secrets-service';
import {
  requestLoggerMiddleware,
  validateSessionMiddleware,
} from '#util/middlewares';
import { validateGlobalBankSyncSession } from '#util/validate-budget-session';

import { FintsError, FintsService } from './services/fints-service';
import type { FintsCredentials } from './services/fints-service';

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
let serviceConfig: string | null = null;

function getService(): FintsService {
  const stored = secretsService.get(SecretName.fints_credentials);
  if (!stored) {
    service = null;
    serviceConfig = null;
    throw new FintsError('FinTS is not configured');
  }
  // Resetting the secret goes through the generic /secret route, which this
  // router never sees; rebuilding on a changed blob keeps the two in step.
  if (!service || serviceConfig !== stored) {
    service = new FintsService(JSON.parse(stored) as FintsCredentials);
    serviceConfig = stored;
  }
  return service;
}

function fail(res: Response, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  debug('request failed: %s', message);
  res.send({ status: 'error', reason: message });
}

// Account routes first: a budget-scoped API key may use them, while setup and
// status below keep requiring an ordinary session, as Enable Banking does.
const bankSync = express.Router();
bankSync.use(validateGlobalBankSyncSession);
app.use(bankSync);

app.use(validateSessionMiddleware);

app.post(
  '/status',
  handleError(async (req: Request, res: Response) => {
    res.send({
      status: 'ok',
      data: {
        configured: secretsService.get(SecretName.fints_credentials) != null,
      },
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
      serviceConfig = JSON.stringify(credentials);
      secretsService.set(SecretName.fints_credentials, serviceConfig);
      res.send({ status: 'ok', data: { configured: true } });
    } catch (error) {
      fail(res, error);
    }
  }),
);

bankSync.post(
  '/accounts',
  handleError(async (req: Request, res: Response) => {
    try {
      // The client keys the picker on `account_id`, while the service names
      // the same value `uid`; translate at the boundary.
      const accounts = (await getService().accounts()).map(account => ({
        account_id: account.uid,
        name: account.name,
        institution: account.institution,
        iban: account.iban,
        accountNumber: account.accountNumber,
        type: account.type,
      }));
      res.send({ status: 'ok', data: { accounts } });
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
      const result = await getService().transactions(
        accountUid,
        startDate,
        endDate,
      );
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
      const result = await getService().submitTan(
        tanReference,
        String(tan ?? ''),
      );
      res.send({ status: 'ok', data: result });
    } catch (error) {
      fail(res, error);
    }
  }),
);
