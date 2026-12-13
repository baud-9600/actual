import createDebug from 'debug';

const debug = createDebug('actual:fints:service');

/**
 * FinTS (HBCI) over PIN/TAN, the German online banking protocol.
 *
 * The library is loaded lazily: it is only needed once a user configures the
 * provider, and `lib-fints` is ESM-only while this package is CommonJS.
 */
export type FintsCredentials = {
  bankUrl: string;
  bankId: string;
  userId: string;
  pin: string;
  productId: string;
  productVersion?: string;
  tanMethod?: string;
};

export type FintsAccount = {
  uid: string;
  iban?: string;
  accountNumber?: string;
  type?: string;
  currency?: string;
  name?: string;
};

export type FintsTransaction = {
  entry_reference?: string;
  booking_date?: string;
  value_date?: string;
  amount: { amount: string; currency: string };
  credit_debit_indicator?: 'CRDT' | 'DBIT';
  creditor?: { name?: string } | null;
  debtor?: { name?: string } | null;
  remittance_information?: string[];
  status?: 'BOOK' | 'PDNG';
};

export type TanChallenge = {
  tanReference: string;
  challenge: string;
  /** Set for decoupled procedures: poll instead of asking the user. */
  decoupled: boolean;
};

export class FintsError extends Error {}

/**
 * One configured bank access. A session keeps the TAN challenge that the bank
 * returned, because continuing it is the only way to finish the dialog.
 */
export class FintsService {
  // lib-fints has no type declarations for the shapes we touch; keeping the
  // client loosely typed avoids pinning the build to a library internals change.
  private client: any = null;
  private pending: Map<string, any> = new Map();

  constructor(private credentials: FintsCredentials) {}

  private async loadLibrary(): Promise<any> {
    try {
      return await import('lib-fints');
    } catch (error) {
      throw new FintsError(
        `lib-fints is not installed: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  async connect(): Promise<void> {
    if (this.client) {
      return;
    }
    const lib = await this.loadLibrary();
    const config = lib.FinTSConfig.forFirstTimeUse(
      this.credentials.productId,
      this.credentials.productVersion ?? '1.0',
      this.credentials.bankUrl,
      this.credentials.bankId,
      this.credentials.userId,
      this.credentials.pin,
    );
    this.client = new lib.FinTSClient(config);

    const first = await this.client.synchronize();
    this.assert(first, 'synchronize');

    const methods: number[] = this.client.config.availableTanMethodIds ?? [];
    const wanted = this.credentials.tanMethod;
    const chosen =
      wanted != null
        ? methods.find(id => String(id) === String(wanted))
        : methods.length === 1
          ? methods[0]
          : undefined;
    if (chosen == null) {
      throw new FintsError(
        `TAN method not available, bank offers: ${methods.join(', ') || 'none'}`,
      );
    }
    this.client.selectTanMethod(chosen);
    const second = await this.client.synchronize();
    this.assert(second, 'synchronize');
  }

  private assert(response: any, what: string): void {
    if (!response?.success) {
      const answers = (response?.bankAnswers ?? [])
        .map((answer: any) => `${answer.code} ${answer.text}`)
        .join('; ');
      throw new FintsError(`${what} failed: ${answers || 'unknown error'}`);
    }
  }

  async accounts(): Promise<FintsAccount[]> {
    await this.connect();
    const info = this.client.getInformation?.() ?? {};
    return (info.accounts ?? []).map((account: any) => ({
      uid: String(account.account_number ?? account.iban),
      iban: account.iban,
      accountNumber: account.account_number,
      type: String(account.type ?? ''),
      currency: account.currency,
      name: account.product_name,
    }));
  }

  /**
   * Fetches statements. Returns either the transactions or a TAN challenge the
   * client has to answer; FinTS asks for one when the period reaches further
   * back than the bank's recent data window.
   */
  async transactions(
    accountUid: string,
    from: string,
    to: string,
  ): Promise<{ transactions: FintsTransaction[] } | { tan: TanChallenge }> {
    await this.connect();
    const account = (await this.accounts()).find(entry => entry.uid === accountUid);
    if (!account) {
      throw new FintsError(`account ${accountUid} is not known to the bank`);
    }

    const response = await this.client.getAccountStatements(
      account.uid,
      new Date(from),
      new Date(to),
    );
    return this.interpret(response, accountUid);
  }

  async submitTan(tanReference: string, tan: string): Promise<any> {
    const pending = this.pending.get(tanReference);
    if (!pending) {
      throw new FintsError('unknown TAN reference');
    }
    const response = await this.client.getAccountStatementsWithTan(
      tanReference,
      tan || undefined,
    );
    return this.interpret(response, pending.accountUid);
  }

  private interpret(
    response: any,
    accountUid: string,
  ): { transactions: FintsTransaction[] } | { tan: TanChallenge } {
    if (response?.requiresTan) {
      const tanReference = String(response.tanReference ?? '');
      this.pending.set(tanReference, { accountUid });
      debug('TAN required for account %s', accountUid);
      return {
        tan: {
          tanReference,
          challenge: String(response.tanChallenge ?? ''),
          decoupled: false,
        },
      };
    }
    this.assert(response, 'statement fetch');

    const transactions: FintsTransaction[] = [];
    for (const statement of response.statements ?? []) {
      for (const entry of statement.transactions ?? []) {
        const date = entry.entryDate ?? entry.valueDate;
        const iso = date instanceof Date ? date.toISOString().slice(0, 10) : '';
        transactions.push({
          entry_reference: entry.bankReference || entry.e2eReference || undefined,
          booking_date: iso,
          value_date: iso,
          amount: {
            amount: String(entry.amount ?? '0'),
            currency: 'EUR',
          },
          credit_debit_indicator: Number(entry.amount) < 0 ? 'DBIT' : 'CRDT',
          creditor: entry.remoteName ? { name: entry.remoteName } : null,
          debtor: null,
          remittance_information: [entry.purpose, entry.additionalInformation]
            .filter(Boolean)
            .map(String),
          status: 'BOOK',
        });
      }
    }
    return { transactions };
  }
}
