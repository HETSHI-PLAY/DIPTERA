import { useApp } from '../../context/AppContext';
import { NativeDialog } from '../NativeDialog';
import { CopyButton } from '../CopyButton';

export function RawJsonModal() {
  const { rawJsonModal, closeRawJsonModal } = useApp();
  const text = rawJsonModal
    ? (typeof rawJsonModal.data === 'string'
        ? rawJsonModal.data
        : JSON.stringify(rawJsonModal.data, null, 2))
    : '';

  return (
    <NativeDialog
      id="raw-json-modal"
      isOpen={Boolean(rawJsonModal)}
      onClose={closeRawJsonModal}
      title={rawJsonModal?.title || 'Raw Wazuh Alert JSON'}
      subtitle="Dokumen _source asli dari Wazuh Indexer tanpa modifikasi."
      wide
      closeButtonId="btn-close-raw-json"
      headerActions={<CopyButton text={text} label="Salin JSON" />}
    >
      <pre id="raw-json-pre" className="dip-pre">
        {text}
      </pre>
    </NativeDialog>
  );
}
