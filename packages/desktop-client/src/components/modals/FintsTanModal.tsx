import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { ButtonWithLoading } from '@actual-app/components/button';
import { InitialFocus } from '@actual-app/components/initial-focus';
import { Input } from '@actual-app/components/input';
import { Text } from '@actual-app/components/text';
import { View } from '@actual-app/components/view';
import { send } from '@actual-app/core/platform/client/connection';

import { Error as ErrorAlert } from '#components/alerts';
import {
  Modal,
  ModalButtons,
  ModalCloseButton,
  ModalHeader,
} from '#components/common/Modal';
import { FormField, FormLabel } from '#components/forms';
import type { Modal as ModalType } from '#modals/modalsSlice';

type FintsTanProps = Extract<ModalType, { name: 'fints-tan' }>['options'];

export function FintsTanModal({
  challenge,
  tanReference,
  onSuccess,
}: FintsTanProps) {
  const { t } = useTranslation();
  const [tan, setTan] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(close: () => void) {
    setIsLoading(true);
    setError(null);

    try {
      const result = await send('fints-submit-tan', { tanReference, tan });
      if (result?.status === 'error') {
        setError(result.reason || t('The bank rejected the TAN.'));
        return;
      }
      if (result?.error) {
        setError(result.reason || result.error);
        return;
      }

      close();
      onSuccess?.();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : t('The TAN could not be submitted.'),
      );
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Modal
      name="fints-tan"
      containerProps={{ style: { width: '28vw', minWidth: 380 } }}
    >
      {({ state }) => (
        <>
          <ModalHeader
            title={t('TAN required')}
            rightContent={<ModalCloseButton onPress={() => state.close()} />}
          />
          <View style={{ display: 'flex', gap: 10 }}>
            <Text style={{ lineHeight: 1.5 }}>
              <Trans>
                The bank asks for approval before it releases this statement:
              </Trans>
            </Text>

            {challenge ? (
              <Text
                style={{
                  fontFamily: 'monospace',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {challenge}
              </Text>
            ) : null}

            <FormField>
              <FormLabel title={t('TAN')} />
              <InitialFocus>
                <Input
                  type="text"
                  value={tan}
                  placeholder={t('Enter the TAN shown by your device')}
                  onChangeValue={setTan}
                />
              </InitialFocus>
            </FormField>

            {error && <ErrorAlert>{error}</ErrorAlert>}
          </View>

          <ModalButtons>
            <ButtonWithLoading
              variant="primary"
              isLoading={isLoading}
              onPress={() => onSubmit(() => state.close())}
            >
              <Trans>Submit</Trans>
            </ButtonWithLoading>
          </ModalButtons>
        </>
      )}
    </Modal>
  );
}
