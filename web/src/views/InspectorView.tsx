import { useMemo, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import { fmtWib } from '../lib/api';
import { flattenWazuhDoc } from '../lib/flattenAlert';
import { CopyButton } from '../components/CopyButton';

export function InspectorView() {
  const { inspectorTarget, switchView, openRawJsonModal } = useApp();
  const [search, setSearch] = useState('');

  const al = inspectorTarget?.alert;
  const fields = useMemo(
    () => (al ? flattenWazuhDoc(al.raw_wazuh_alert || al, al.alert_id) : []),
    [al],
  );

  const visibleFields = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return fields;
    return fields.filter((f) => f.key.toLowerCase().includes(q) || f.value.toLowerCase().includes(q));
  }, [fields, search]);

  if (!al) {
    return (
      <section id="view-triage-inspector" aria-label="Inspector Alert Detail">
        <Card padding={6} variant="muted">
          <VStack gap={2} hAlign="center">
            <Heading level={3}>Belum ada alert dipilih</Heading>
            <Button size="sm" variant="primary" label="Kembali ke AI Triage" onClick={() => switchView('triage')} />
          </VStack>
        </Card>
      </section>
    );
  }

  return (
    <section id="view-triage-inspector" aria-label="Inspector Alert Detail">
      <VStack gap={4}>
        <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
          <HStack gap={2} vAlign="center">
            <Button size="sm" variant="ghost" label="← Kembali" onClick={() => switchView(inspectorTarget.backView || 'triage')} />
            <Heading level={2}>Inspector Alert: {al.alert_id}</Heading>
          </HStack>
          <HStack gap={2}>
            <Button size="sm" variant="secondary" label="Raw JSON" onClick={() => openRawJsonModal(`Alert ${al.alert_id}`, al.raw_wazuh_alert || al)} />
          </HStack>
        </HStack>

        <Card padding={4}>
          <HStack gap={2} wrap="wrap" vAlign="center">
            <Badge variant="teal" label={al.tenant || '—'} />
            <Badge variant="warning" label={`Rule ${al.rule_id} (Lv ${al.rule_level})`} />
            <Badge variant="neutral" label={`Agent: ${al.agent_name}`} />
            <Badge variant="info" label={`IP: ${al.src_ip}`} />
            <Text type="supporting" color="secondary" className="mono tabular">{fmtWib(al.timestamp)}</Text>
          </HStack>
        </Card>

        <input
          id="insp-search"
          type="search"
          className="dip-native-input"
          style={{ maxInlineSize: 360 }}
          value={search}
          placeholder="Filter nama field atau nilai… (/)"
          aria-label="Filter field inspector"
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="dip-table-wrap">
          <table className="dip-table">
            <thead>
              <tr>
                <th scope="col">Tipe</th>
                <th scope="col">Field Path</th>
                <th scope="col">Value</th>
                <th scope="col">Salin</th>
              </tr>
            </thead>
            <tbody>
              {visibleFields.map((f) => (
                <tr key={f.key}>
                  <td className="mono">{f.typeGlyph}</td>
                  <td className="mono">{f.key}</td>
                  <td className="mono" style={{ wordBreak: 'break-all' }}>{f.value}</td>
                  <td><CopyButton text={f.value} label="Salin" size="sm" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </VStack>
    </section>
  );
}
