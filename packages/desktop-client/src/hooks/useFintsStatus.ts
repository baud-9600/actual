import { useEffect, useState } from 'react';

import { send } from '@actual-app/core/platform/client/connection';

import { useSyncServerStatus } from './useSyncServerStatus';

export function useFintsStatus() {
  const [configuredFints, setConfiguredFints] = useState<boolean | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const status = useSyncServerStatus();

  useEffect(() => {
    async function fetch() {
      setIsLoading(true);
      try {
        const result = await send('fints-status');
        setConfiguredFints(
          Boolean(result?.data?.configured ?? result?.configured),
        );
      } catch {
        setConfiguredFints(false);
      } finally {
        setIsLoading(false);
      }
    }

    if (status === 'online') {
      void fetch();
    } else {
      setConfiguredFints(false);
      setIsLoading(false);
    }
  }, [status]);

  return {
    configuredFints,
    isLoading,
  };
}
