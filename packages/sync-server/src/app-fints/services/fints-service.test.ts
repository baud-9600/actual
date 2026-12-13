import { beforeEach, describe, expect, it, vi } from 'vitest';

type FakeClient = {
  config: {
    availableTanMethods: Array<{ id: number; name: string }>;
    selectedTanMethod?: { id: number };
    selectTanMethod: (id: number) => void;
    bankingInformation: { upd: { bankAccounts: unknown[] } };
  };
  synchronize: ReturnType<typeof vi.fn>;
  synchronizeWithTan: ReturnType<typeof vi.fn>;
  canGetAccountStatements: () => boolean;
  canGetCreditCardStatements: () => boolean;
  getAccountStatements: ReturnType<typeof vi.fn>;
  getAccountStatementsWithTan: ReturnType<typeof vi.fn>;
};

let client: FakeClient | null = null;
let selected: number | null = null;

vi.mock('lib-fints', () => {
  const account = {
    accountNumber: '03497305',
    iban: 'DE89830944950103497305',
    bank: { country: 280, bankId: '83094495' },
    accountType: 'CheckingAccount',
    currency: 'EUR',
    product: 'Girokonto',
    holder1: 'Test',
  };

  class FinTSClient {
    config: FakeClient['config'];

    constructor() {
      selected = null;
      this.config = {
        availableTanMethods: [{ id: 962, name: 'SmartTAN manuell' }],
        selectTanMethod: (id: number) => {
          selected = id;
          this.config.selectedTanMethod = { id };
        },
        bankingInformation: { upd: { bankAccounts: [account] } },
      };
      client = this as unknown as FakeClient;
    }

    synchronize = vi.fn().mockResolvedValue({
      success: true,
      requiresTan: false,
      bankAnswers: [],
    });

    synchronizeWithTan = vi.fn().mockResolvedValue({
      success: true,
      requiresTan: false,
      bankAnswers: [],
    });

    canGetAccountStatements = () => true;

    canGetCreditCardStatements = () => false;

    getAccountStatements = vi.fn();

    getAccountStatementsWithTan = vi.fn();
  }

  return {
    FinTSConfig: { forFirstTimeUse: () => ({}) },
    FinTSClient,
  };
});

function fake(): FakeClient {
  if (!client) {
    throw new Error('the fake FinTS client was not created');
  }
  return client;
}

const statement = (entry = {}) => ({
  success: true,
  requiresTan: false,
  bankAnswers: [],
  statements: [
    {
      closingBalance: { date: new Date('2026-12-10T00:00:00Z'), value: 1000.5 },
      transactions: [
        {
          entryDate: new Date('2026-12-10T00:00:00Z'),
          valueDate: new Date('2026-12-10T00:00:00Z'),
          amount: -12.34,
          bankReference: 'REF-1',
          remoteName: 'REWE Markt',
          purpose: 'REWE SAGT DANKE',
          additionalInformation: 'Karte',
          ...entry,
        },
      ],
    },
  ],
});

async function service(tanMethod?: string) {
  const { FintsService } = await import('./fints-service');
  return new FintsService({
    bankUrl: 'https://example.invalid/fints',
    bankId: '83094495',
    userId: 'user',
    pin: 'pin',
    productId: 'product',
    tanMethod,
  });
}

describe('FintsService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client = null;
    selected = null;
  });

  it('lists the accounts the bank reports and selects the wanted TAN method', async () => {
    const fints = await service('962');
    const accounts = await fints.accounts();

    expect(accounts).toEqual([
      expect.objectContaining({
        uid: 'DE89830944950103497305',
        accountNumber: '03497305',
        name: 'Girokonto',
        institution: '83094495',
      }),
    ]);
    expect(selected).toBe(962);
  });

  it('maps a booking to the shape reconciliation consumes', async () => {
    const fints = await service();
    await fints.accounts();
    fake().getAccountStatements.mockResolvedValue(statement());

    const result = await fints.transactions(
      'DE89830944950103497305',
      '2026-12-01',
      '2026-12-10',
    );

    expect(result).toEqual({
      transactions: [
        {
          transactionId: 'REF-1',
          date: '2026-12-10',
          valueDate: '2026-12-10',
          payeeName: 'REWE Markt',
          notes: 'REWE SAGT DANKE Karte',
          amount: -12.34,
          transactionAmount: { amount: '-12.34', currency: 'EUR' },
          booked: true,
          bankReference: 'REF-1',
        },
      ],
      // 1000.50 EUR as cents.
      startingBalance: 100050,
    });
  });

  it('returns a TAN challenge and finishes the dialog with it', async () => {
    const fints = await service();
    await fints.accounts();
    fake().getAccountStatements.mockResolvedValue({
      success: false,
      requiresTan: true,
      tanReference: 'TAN-1',
      tanChallenge: 'Bitte TAN eingeben',
      bankAnswers: [],
    });

    const first = await fints.transactions(
      'DE89830944950103497305',
      '2026-12-01',
      '2026-12-10',
    );
    expect(first).toEqual({
      tan: {
        tanReference: 'TAN-1',
        challenge: 'Bitte TAN eingeben',
        decoupled: false,
      },
    });

    fake().getAccountStatementsWithTan.mockResolvedValue(statement());
    const continued = await fints.submitTan('TAN-1', '123456');

    expect(fake().getAccountStatementsWithTan).toHaveBeenCalledWith(
      'TAN-1',
      '123456',
    );
    expect(continued).toEqual(
      expect.objectContaining({ startingBalance: 100050 }),
    );
  });

  it('refuses a TAN method the bank does not offer', async () => {
    const fints = await service('999');
    await expect(fints.accounts()).rejects.toThrow(/not available/);
  });
});
