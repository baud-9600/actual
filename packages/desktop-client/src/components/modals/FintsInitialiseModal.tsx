import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { ButtonWithLoading } from '@actual-app/components/button';
import { InitialFocus } from '@actual-app/components/initial-focus';
import { Input } from '@actual-app/components/input';
import { Text } from '@actual-app/components/text';
import { View } from '@actual-app/components/view';
import { send } from '@actual-app/core/platform/client/connection';

import { useAuth } from '#auth/AuthProvider';
import { Permissions } from '#auth/types';
import { Error as ErrorAlert } from '#components/alerts';
import {
  Modal,
  ModalButtons,
  ModalCloseButton,
  ModalHeader,
} from '#components/common/Modal';
import { FormField, FormLabel } from '#components/forms';
import type { Modal as ModalType } from '#modals/modalsSlice';

type FintsInitialiseProps = Extract<
  ModalType,
  { name: 'fints-init' }
>['options'];

type FormValues = {
  bankUrl: string;
  bankId: string;
  userId: string;
  pin: string;
  productId: string;
  productVersion: string;
  tanMethod: string;
};

type Field = {
  key: keyof FormValues;
  label: string;
  placeholder: string;
  required?: boolean;
  password?: boolean;
};

const EMPTY: FormValues = {
  bankUrl: '',
  bankId: '',
  userId: '',
  pin: '',
  productId: '',
  productVersion: '1.0',
  tanMethod: '',
};

export function FintsInitialiseModal({ onSuccess }: FintsInitialiseProps) {
  const { t } = useTranslation();
  const { hasPermission } = useAuth();
  const isAdmin = hasPermission(Permissions.ADMINISTRATOR);
  const [values, setValues] = useState<FormValues>(EMPTY);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fields: Field[] = [
    {
      key: 'bankUrl',
      label: t('FinTS endpoint'),
      placeholder: 'https://fints1.example.de/cgi-bin/hbciservlet',
      required: true,
    },
    {
      key: 'bankId',
      label: t('Bank code (BLZ)'),
      placeholder: '12345678',
      required: true,
    },
    {
      key: 'userId',
      label: t('Online banking user id'),
      placeholder: t('VR-NetKey or user id'),
      required: true,
    },
    {
      key: 'pin',
      label: t('PIN'),
      placeholder: t('Online banking PIN'),
      required: true,
      password: true,
    },
    {
      key: 'productId',
      label: t('Product id'),
      placeholder: t('Product id registered with the ZKA'),
      required: true,
    },
    {
      key: 'productVersion',
      label: t('Product version'),
      placeholder: '1.0',
    },
    {
      key: 'tanMethod',
      label: t('TAN method'),
      placeholder: t('e.g. 962 for SmartTAN manual'),
    },
  ];

  function update(key: keyof FormValues, value: string) {
    setValues(current => ({ ...current, [key]: value }));
  }

  async function onSubmit(close: () => void) {
    if (!isAdmin) return;

    const missing = fields.filter(
      field => field.required && !values[field.key],
    );
    if (missing.length > 0) {
      setError(
        t('Please fill in: {{fields}}', {
          fields: missing.map(field => field.label).join(', '),
        }),
      );
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const result = await send('fints-configure', {
        bankUrl: values.bankUrl.trim(),
        bankId: values.bankId.trim(),
        userId: values.userId.trim(),
        pin: values.pin,
        productId: values.productId.trim(),
        productVersion: values.productVersion.trim() || '1.0',
        tanMethod: values.tanMethod.trim() || undefined,
      });

      if (result?.status === 'error') {
        setError(result.reason || t('The bank rejected the credentials.'));
        return;
      }
      if (result?.error) {
        setError(result.reason || result.error);
        return;
      }

      onSuccess();
      close();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : t('Could not validate the credentials.'),
      );
    } finally {
      setIsLoading(false);
    }
  }

  const firstEmpty = fields.find(field => !values[field.key])?.key;

  return (
    <Modal
      name="fints-init"
      containerProps={{ style: { width: '32vw', minWidth: 440 } }}
    >
      {({ state }) => (
        <>
          <ModalHeader
            title={t('Set up FinTS')}
            rightContent={<ModalCloseButton onPress={() => state.close()} />}
          />
          <View style={{ display: 'flex', gap: 10 }}>
            {!isAdmin && (
              <ErrorAlert>
                <Trans>
                  Only an administrator can configure bank sync credentials.
                </Trans>
              </ErrorAlert>
            )}

            <Text style={{ lineHeight: 1.5 }}>
              <Trans>
                FinTS is the German PIN/TAN protocol. The credentials are sent
                once to the sync server, which then reads accounts and
                statements. Leave the TAN method empty to let the bank pick its
                only method.
              </Trans>
            </Text>

            {fields.map(field => {
              const input = (
                <Input
                  type={field.password ? 'password' : 'text'}
                  value={values[field.key]}
                  placeholder={field.placeholder}
                  onChangeValue={value => update(field.key, value)}
                />
              );
              return (
                <FormField key={field.key}>
                  <FormLabel title={field.label} />
                  {field.key === firstEmpty ? (
                    <InitialFocus>{input}</InitialFocus>
                  ) : (
                    input
                  )}
                </FormField>
              );
            })}

            {error && <ErrorAlert>{error}</ErrorAlert>}
          </View>

          <ModalButtons>
            <ButtonWithLoading
              variant="primary"
              isLoading={isLoading}
              isDisabled={!isAdmin}
              onPress={() => onSubmit(() => state.close())}
            >
              <Trans>Save and connect</Trans>
            </ButtonWithLoading>
          </ModalButtons>
        </>
      )}
    </Modal>
  );
}
