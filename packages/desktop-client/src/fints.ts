import { sendCatch } from '@actual-app/core/platform/client/connection';
import type {
  AccountEntity,
  SyncServerFintsAccount,
} from '@actual-app/core/types/models';

import { pushModal } from '#modals/modalsSlice';
import type { AppDispatch } from '#redux/store';

type FintsAccountsResponse = {
  status?: string;
  reason?: string;
  error?: string;
  data?: { accounts?: SyncServerFintsAccount[] };
  accounts?: SyncServerFintsAccount[];
};

/**
 * FinTS has no redirect: the credentials are stored once, and every link
 * attempt only lists the accounts the bank reports.
 */
export async function authorizeBank(
  dispatch: AppDispatch,
  upgradingAccountId?: AccountEntity['id'],
) {
  const response = await sendCatch('fints-accounts');
  if (response.error) {
    throw new Error(response.error.message);
  }

  const body = response.data as FintsAccountsResponse | undefined;
  if (body?.status === 'error') {
    throw new Error(body.reason || 'FinTS request failed');
  }

  const accounts = body?.data?.accounts ?? body?.accounts ?? [];
  if (accounts.length === 0) {
    throw new Error('The bank reported no accounts for this access.');
  }

  dispatch(
    pushModal({
      modal: {
        name: 'select-linked-accounts',
        options: {
          externalAccounts: accounts,
          syncSource: 'fints',
          upgradingAccountId,
        },
      },
    }),
  );
}
