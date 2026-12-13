import { createHash } from 'node:crypto';

import createDebug from 'debug';
import type {
  BankAccount,
  ClientResponse,
  FinTSClient,
  FinTSConfig,
  StatementResponse,
  Transaction as StatementTransaction,
} from 'lib-fints';

const debug = createDebug('actual:fints:service');

/**
 * FinTS (HBCI) over PIN/TAN, the German online banking protocol.
 *
 * `lib-fints` is loaded lazily: it is only needed once a user configures the
 * provider, and keeping the import out of the module graph lets the server
 * start without it.
 */
export type FintsCredentials = {
  bankUrl: string;
  bankId: string;
  userId: string;
  pin: string;
  productId: string;
  productVersion?: string;
  /** FinTS TAN method id, e.g. 962 for SmartTAN manual. */
  tanMethod?: string;
};

export type FintsAccount = {
  /** Stable id stored as `accounts.account_id`. */
  uid: string;
  iban?: string;
  accountNumber: string;
  name: string;
  institution: string;
  type: string;
  currency?: string;
};

/** The shape `normalizeBankSyncTransactions` in loot-core consumes. */
export type FintsTransaction = {
  transactionId: string;
  date: string;
  valueDate: string;
  payeeName: string;
  notes: string;
  amount: number;
  transactionAmount: { amount: string; currency: string };
  booked: true;
  bankReference?: string;
};

export type TanChallenge = {
  tanReference: string;
  challenge: string;
  /** Set for decoupled procedures: the bank approves in its own app. */
  decoupled: boolean;
};

export type FintsTransactionsResult = {
  transactions: FintsTransaction[];
  /** Balance after the newest statement, in cents, or null. */
  startingBalance: number | null;
};

export class FintsError extends Error {}

type FinTsLibrary = {
  FinTSConfig: {
    forFirstTimeUse(
      productId: string,
      productVersion: string,
      url: string,
      bankId: string,
      userId?: string,
      pin?: string,
      customerId?: string,
      countryCode?: number,
    ): FinTSConfig;
  };
  FinTSClient: new (config: FinTSConfig) => FinTSClient;
};

type PendingTan = {
  kind: 'statements' | 'synchronize';
  accountUid?: string;
};

/**
 * One configured bank access. A session keeps the TAN challenge the bank
 * returned, because continuing it is the only way to finish the dialog.
 */
export class FintsService {
  private client: FinTSClient | null = null;
  private lib: FinTsLibrary | null = null;
  private pending: Map<string, PendingTan> = new Map();

  constructor(private credentials: FintsCredentials) {}

  private async loadLibrary(): Promise<FinTsLibrary> {
    if (this.lib) {
      return this.lib;
    }
    try {
      this.lib = await import('lib-fints');
      return this.lib;
    } catch (error) {
      throw new FintsError(
        `lib-fints is not installed: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  /** The connected client, or an error naming the missing dialog. */
  private get bank(): FinTSClient {
    if (!this.client) {
      throw new FintsError('the FinTS client is not connected');
    }
    return this.client;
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
    const client = new lib.FinTSClient(config);
    this.client = client;

    const first = await client.synchronize();
    if (first.requiresTan) {
      this.rememberTan(first, { kind: 'synchronize' });
      throw new FintsError(
        `The bank asks for a TAN to register this client: ${
          first.tanChallenge ?? 'no challenge text'
        }`,
      );
    }
    this.assert(first, 'synchronize');

    const methods = client.config.availableTanMethods;
    const wanted = this.credentials.tanMethod;
    if (wanted != null) {
      const match = methods.find(entry => String(entry.id) === String(wanted));
      if (!match) {
        throw new FintsError(
          `TAN method ${wanted} is not available, the bank offers: ${
            methods.map(entry => `${entry.id} (${entry.name})`).join(', ') ||
            'none'
          }`,
        );
      }
      client.config.selectTanMethod(match.id);
    } else if (methods.length === 1 && methods[0]) {
      client.config.selectTanMethod(methods[0].id);
    } else if (methods.length > 1) {
      throw new FintsError(
        `The bank offers several TAN methods (${methods
          .map(entry => `${entry.id} (${entry.name})`)
          .join(', ')}); set tanMethod in the credentials.`,
      );
    }

    // The first dialog only carries the bank parameters; the account list
    // (UPD) arrives with the next dialog under the selected TAN method.
    if (client.config.selectedTanMethod) {
      const second = await client.synchronize();
      if (second.requiresTan) {
        this.rememberTan(second, { kind: 'synchronize' });
        throw new FintsError(
          `The bank asks for a TAN to register this client: ${
            second.tanChallenge ?? 'no challenge text'
          }`,
        );
      }
      this.assert(second, 'synchronize');
    }
  }

  async accounts(): Promise<FintsAccount[]> {
    await this.connect();
    const accounts =
      this.bank.config.bankingInformation.upd?.bankAccounts ?? [];
    return accounts.map(account => this.describe(account));
  }

  private describe(account: BankAccount): FintsAccount {
    const accountNumber = String(account.accountNumber ?? account.iban ?? '');
    return {
      uid: account.iban ? String(account.iban) : accountNumber,
      iban: account.iban ? String(account.iban) : undefined,
      accountNumber,
      name:
        String(account.product ?? '').trim() ||
        String(account.iban ?? accountNumber),
      // FinTS does not report a display name for the bank; the bank code is
      // the stable, honest identifier we have.
      institution: this.credentials.bankId,
      type: String(account.accountType ?? ''),
      currency: account.currency,
    };
  }

  private findAccount(accountUid: string): BankAccount {
    const accounts =
      this.bank.config.bankingInformation.upd?.bankAccounts ?? [];
    const account = accounts.find(
      entry => this.describe(entry).uid === accountUid,
    );
    if (!account) {
      throw new FintsError(`account ${accountUid} is not known to the bank`);
    }
    return account;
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
  ): Promise<FintsTransactionsResult | { tan: TanChallenge }> {
    await this.connect();
    const account = this.findAccount(accountUid);

    const response = await this.statementsFor(account, from, to);
    if (response.requiresTan) {
      this.rememberTan(response, { kind: 'statements', accountUid });
      return { tan: this.challenge(response) };
    }
    return this.interpret(response, accountUid);
  }

  private statementsFor(
    account: BankAccount,
    from: string,
    to: string,
  ): Promise<StatementResponse> {
    const start = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T23:59:59Z`);
    // Atruvia exposes a credit card through the ordinary statement command and
    // does not support DKKKU, so account statements come first.
    if (this.bank.canGetAccountStatements(account)) {
      return this.bank.getAccountStatements(account, start, end);
    }
    if (this.bank.canGetCreditCardStatements(account)) {
      return this.bank.getCreditCardStatements(account, start, end);
    }
    throw new FintsError(
      `the bank does not offer statements for ${this.describe(account).uid}`,
    );
  }

  async submitTan(
    tanReference: string,
    tan: string,
  ): Promise<
    { continued: true } | FintsTransactionsResult | { tan: TanChallenge }
  > {
    const pending = this.pending.get(tanReference);
    if (!pending) {
      throw new FintsError('unknown TAN reference');
    }
    this.pending.delete(tanReference);

    if (pending.kind === 'synchronize') {
      const response = await this.bank.synchronizeWithTan(
        tanReference,
        tan || undefined,
      );
      this.assert(response, 'synchronize');
      // The dialog is complete now; the caller retries the request that
      // triggered it, and connect() sees the populated configuration.
      return { continued: true };
    }

    if (!pending.accountUid) {
      throw new FintsError('the pending TAN has no account');
    }
    const response = await this.bank.getAccountStatementsWithTan(
      tanReference,
      tan || undefined,
    );
    if (response.requiresTan) {
      this.rememberTan(response, pending);
      return { tan: this.challenge(response) };
    }
    return this.interpret(response, pending.accountUid);
  }

  private rememberTan(response: ClientResponse, pending: PendingTan): void {
    const tanReference = String(response.tanReference ?? '');
    if (!tanReference) {
      throw new FintsError('the bank asked for a TAN without a reference');
    }
    this.pending.set(tanReference, pending);
    debug('TAN required (%s)', pending.kind);
  }

  private challenge(response: ClientResponse): TanChallenge {
    return {
      tanReference: String(response.tanReference ?? ''),
      challenge: String(response.tanChallenge ?? ''),
      decoupled: false,
    };
  }

  private assert(response: ClientResponse, what: string): void {
    if (!response.success) {
      const answers = response.bankAnswers
        .map(answer => `${answer.code} ${answer.text}`)
        .join('; ');
      throw new FintsError(`${what} failed: ${answers || 'unknown error'}`);
    }
  }

  private interpret(
    response: StatementResponse,
    accountUid: string,
  ): FintsTransactionsResult {
    this.assert(response, 'statement fetch');

    const transactions: FintsTransaction[] = [];
    let newest: { date: number; value: number } | null = null;

    for (const statement of response.statements) {
      const closing = statement.closingBalance;
      if (closing?.date) {
        const stamp = new Date(closing.date).getTime();
        if (!newest || stamp > newest.date) {
          newest = { date: stamp, value: Number(closing.value) };
        }
      }

      for (const entry of statement.transactions) {
        const booking = entry.entryDate ?? entry.valueDate;
        const iso = this.isoDate(booking);
        const amount = Number(entry.amount ?? 0);
        const reference = this.referenceFor(accountUid, entry, iso, amount);
        transactions.push({
          transactionId: reference,
          date: iso,
          valueDate: this.isoDate(entry.valueDate ?? booking),
          payeeName: String(entry.remoteName ?? '').trim() || 'Unknown',
          notes: [entry.purpose, entry.additionalInformation]
            .filter(Boolean)
            .join(' ')
            .trim(),
          amount,
          transactionAmount: { amount: String(amount), currency: 'EUR' },
          booked: true,
          bankReference: entry.bankReference || undefined,
        });
      }
    }

    return {
      transactions,
      startingBalance: newest === null ? null : Math.round(newest.value * 100),
    };
  }

  /**
   * The bank reference is the only stable identity a booking has. Some banks
   * leave it empty, so fall back to a hash of the fields that make the booking
   * unique; it stays the same across syncs, which is what reconciliation needs.
   */
  private referenceFor(
    accountUid: string,
    entry: StatementTransaction,
    iso: string,
    amount: number,
  ): string {
    const reference = String(entry.bankReference ?? '').trim();
    if (reference) {
      return reference;
    }
    const e2e = String(entry.e2eReference ?? '').trim();
    if (e2e) {
      return e2e;
    }
    const seed = [
      accountUid,
      iso,
      String(amount),
      String(entry.purpose ?? ''),
      String(entry.remoteName ?? ''),
    ].join('|');
    return `fints-${createHash('sha1').update(seed).digest('hex')}`;
  }

  private isoDate(value: Date | undefined): string {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      return value.toISOString().slice(0, 10);
    }
    return '';
  }
}
