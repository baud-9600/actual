// FinTS (HBCI) account and challenge types, mirroring the sync-server routes.

export type SyncServerFintsAccount = {
  /** IBAN when the bank reports one, otherwise the account number. */
  account_id: string;
  name: string;
  institution: string;
  iban?: string;
  accountNumber?: string;
  type?: string;
  /** The picker may show a balance; FinTS reports it with the statements. */
  balance?: number;
};

export type FintsTanChallenge = {
  tanReference: string;
  challenge: string;
  decoupled: boolean;
};
