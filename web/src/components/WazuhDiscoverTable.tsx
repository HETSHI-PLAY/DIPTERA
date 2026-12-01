import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { CopyButton } from './CopyButton';
import { flattenWazuhDoc } from '../lib/flattenAlert';
import {
  formatDiscoverTime,
  getFieldLabel,
  isBlockedColumnKey,
  isColumnActive,
  isMonoField,
  normalizeColumnKey,
  resolveFieldValue,
  WAZUH_FIELD_CATALOG,
} from '../lib/wazuhFields';

interface WazuhFieldPickerProps {
  selectedFields: string[];
  defaults: string[];
  allowStatus?: boolean;
  discoveredKeys?: string[];
  onChange: (next: string[]) => void;
  onClose: () => void;
  onMinOneWarning?: () => void;
}

export function WazuhFieldPicker({
  selectedFields,
  defaults,
  allowStatus = false,
  discoveredKeys = [],
  onChange,
  onClose,
  onMinOneWarning,
}: WazuhFieldPickerProps) {
  const [filter, setFilter] = useState('');

  const baseOptions = useMemo(() => {
    const baseKeys = WAZUH_FIELD_CATALOG.filter((f) => allowStatus || !f.liveOnly);
    const knownKeySet = new Set(baseKeys.map((f) => f.key));
    const extras = selectedFields
      .filter((k) => !knownKeySet.has(k) && !isBlockedColumnKey(k))
      .map((k) => ({ key: k, label: k }));
    return [...baseKeys, ...extras];
  }, [allowStatus, selectedFields]);

  const query = filter.trim().toLowerCase();

  const visibleBaseOptions = useMemo(() => {
    if (!query) return baseOptions;
    return baseOptions.filter(
      (opt) => opt.key.toLowerCase().includes(query) || opt.label.toLowerCase().includes(query),
    );
  }, [baseOptions, query]);

  const extraDiscovered = useMemo(() => {
    const activeSet = new Set(selectedFields);
    const list = discoveredKeys.filter((k) => !activeSet.has(k) && !isBlockedColumnKey(k));
    if (!query) return list.slice(0, 24);
    return list.filter((k) => k.toLowerCase().includes(query)).slice(0, 40);
  }, [discoveredKeys, query, selectedFields]);

  function toggleKey(rawKey: string) {
    const key = normalizeColumnKey(rawKey);
    if (isBlockedColumnKey(key)) return;
    if (selectedFields.includes(key)) {
      if (selectedFields.length <= 1) {
        onMinOneWarning?.();
        return;
      }
      onChange(selectedFields.filter((k) => k !== key));
    } else {
      onChange([...selectedFields, key]);
    }
  }

  return (
    <Card padding={3}>
      <VStack gap={3}>
        <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
          <Text weight="semibold">
            Pilih Kolom Field (Wazuh ID tetap disembunyikan sampai baris dibuka)
          </Text>
          <HStack gap={1.5} wrap="wrap" vAlign="center">
            <input
              type="search"
              className="dip-native-input"
              style={{ inlineSize: 240 }}
              value={filter}
              placeholder="Cari field (data.srcip, user_agent…)"
              aria-label="Cari kolom field Wazuh"
              onChange={(e) => setFilter(e.target.value)}
            />
            <Button
              size="sm"
              variant="ghost"
              label="Reset Default"
              onClick={() => onChange(defaults.slice())}
            />
            <Button size="sm" variant="ghost" label="Tutup" onClick={onClose} />
          </HStack>
        </HStack>

        <div className="dip-field-picker-grid">
          {visibleBaseOptions.map((opt) => {
            const checked = selectedFields.includes(opt.key);
            return (
              <label key={opt.key} className={`dip-field-chip${checked ? ' is-selected' : ''}`}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleKey(opt.key)}
                />
                <span className="mono">{opt.label}</span>
              </label>
            );
          })}
        </div>

        {extraDiscovered.length > 0 ? (
          <VStack gap={1.5}>
            <Text type="supporting" color="secondary">
              Field Tersedia di Alert Saat Ini ({extraDiscovered.length} ditampilkan)
            </Text>
            <div className="dip-field-picker-grid">
              {extraDiscovered.map((key) => {
                const checked = isColumnActive(selectedFields, key);
                return (
                  <label key={key} className={`dip-field-chip${checked ? ' is-selected' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleKey(key)}
                    />
                    <span className="mono">{key}</span>
                  </label>
                );
              })}
            </div>
          </VStack>
        ) : null}
      </VStack>
    </Card>
  );
}

interface WazuhDiscoverTableProps {
  rows: any[];
  columns: string[];
  expandedIds: Set<string>;
  onToggleExpand: (id: string) => void;
  onToggleColumn: (fieldKey: string) => void;
  showCheckbox?: boolean;
  selectedIds?: Set<string>;
  onToggleSelect?: (id: string, checked: boolean) => void;
  renderRowActions?: (row: any) => ReactNode;
  renderExpandedActions?: (row: any) => ReactNode;
}

function rowBadgeForStatus(row: any): 'error' | 'warning' | 'success' | 'info' | 'neutral' {
  const code = String(row?.status_code || '').toLowerCase();
  if (code === 'queued_tp') return 'error';
  if (code === 'queued_review') return 'warning';
  if (code === 'case_created') return 'success';
  if (code === 'excluded') return 'info';
  return 'neutral';
}

export function WazuhDiscoverTable({
  rows,
  columns,
  expandedIds,
  onToggleExpand,
  onToggleColumn,
  showCheckbox = false,
  selectedIds,
  onToggleSelect,
  renderRowActions,
  renderExpandedActions,
}: WazuhDiscoverTableProps) {
  const [docTabById, setDocTabById] = useState<Record<string, 'table' | 'json'>>({});
  const [fieldFilterById, setFieldFilterById] = useState<Record<string, string>>({});

  const safeCols = useMemo(() => {
    const filtered = (columns || []).filter((k) => !isBlockedColumnKey(k));
    return filtered.length ? filtered : ['rule_description'];
  }, [columns]);

  const hasActionsCol = Boolean(renderRowActions);
  const totalCols = (showCheckbox ? 1 : 0) + 2 + safeCols.length + (hasActionsCol ? 1 : 0);

  return (
    <div className="dip-table-wrap">
      <table className="dip-table">
        <thead>
          <tr>
            {showCheckbox ? <th style={{ inlineSize: 38 }} aria-label="Pilih" /> : null}
            <th style={{ inlineSize: 38 }} aria-label="Expand" />
            <th style={{ inlineSize: 170 }}>Time</th>
            {safeCols.map((colKey) => (
              <th key={colKey}>
                <span className="mono">{getFieldLabel(colKey)}</span>
              </th>
            ))}
            {hasActionsCol ? <th style={{ inlineSize: 110 }}>Aksi</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const id = String(row.alert_id || row._id || '');
            const isExpanded = expandedIds.has(id);
            const isChecked = Boolean(selectedIds?.has(id));
            const curTab = docTabById[id] === 'json' ? 'json' : 'table';
            const docFilter = String(fieldFilterById[id] || '');
            const docFilterLow = docFilter.trim().toLowerCase();
            const rawDoc = row.raw_wazuh_alert || row;
            const jsonDoc = { _id: id, ...rawDoc };
            const flatFields = isExpanded
              ? flattenWazuhDoc(rawDoc, id).filter((f) => {
                  if (!docFilterLow) return true;
                  return (
                    f.key.toLowerCase().includes(docFilterLow) ||
                    f.value.toLowerCase().includes(docFilterLow)
                  );
                })
              : [];

            return (
              <Fragment key={id}>
                <tr
                  className={`dip-discover-row${isExpanded ? ' is-expanded' : ''}`}
                  onClick={(e) => {
                    const target = e.target as HTMLElement | null;
                    if (target?.closest('button, input, a, select, label')) return;
                    onToggleExpand(id);
                  }}
                >
                  {showCheckbox ? (
                    <td onClick={(e) => e.stopPropagation()}>
                      <CheckboxInput
                        label={`Pilih alert ${id}`}
                        isLabelHidden
                        value={isChecked}
                        onChange={(chk) => onToggleSelect?.(id, chk)}
                      />
                    </td>
                  ) : null}
                  <td>
                    <Button
                      size="sm"
                      variant="ghost"
                      label={isExpanded ? '▾' : '▸'}
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? 'Tutup dokumen' : 'Buka dokumen'}
                      onClick={() => onToggleExpand(id)}
                    />
                  </td>
                  <td className="mono tabular" style={{ whiteSpace: 'nowrap' }}>
                    {formatDiscoverTime(row.timestamp)}
                  </td>

                  {safeCols.map((colKey) => {
                    const val = resolveFieldValue(row, colKey);
                    if (colKey === 'tenant') {
                      return (
                        <td key={colKey}>
                          <Badge variant="teal" label={val} />
                        </td>
                      );
                    }
                    if (colKey === 'status') {
                      return (
                        <td key={colKey}>
                          <Badge variant={rowBadgeForStatus(row)} label={val} />
                        </td>
                      );
                    }
                    if (colKey === 'rule_level') {
                      const lv = Number(row.rule_level ?? rawDoc?.rule?.level ?? 0);
                      const variant = lv >= 12 ? 'error' : lv >= 7 ? 'warning' : 'neutral';
                      return (
                        <td key={colKey}>
                          <Badge variant={variant} label={val} />
                        </td>
                      );
                    }
                    if (colKey === 'http_status' && val !== '—') {
                      return (
                        <td key={colKey}>
                          <Badge variant="neutral" label={val} />
                        </td>
                      );
                    }
                    return (
                      <td
                        key={colKey}
                        className={isMonoField(colKey) ? 'mono' : undefined}
                        style={{ wordBreak: 'break-word' }}
                      >
                        {val}
                      </td>
                    );
                  })}

                  {hasActionsCol ? (
                    <td onClick={(e) => e.stopPropagation()}>
                      {renderRowActions ? renderRowActions(row) : null}
                    </td>
                  ) : null}
                </tr>

                {isExpanded ? (
                  <tr>
                    <td colSpan={totalCols} className="dip-expanded-cell">
                      <div className="dip-expanded-box">
                        <VStack gap={3}>
                          <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                            <HStack gap={2} vAlign="center" wrap="wrap">
                              <Text weight="semibold">Expanded document</Text>
                              <Badge variant="neutral" label={`_id: ${id}`} />
                            </HStack>
                            <HStack gap={1.5} wrap="wrap">
                              {renderExpandedActions ? renderExpandedActions(row) : null}
                              <CopyButton text={JSON.stringify(jsonDoc, null, 2)} label="Salin JSON" />
                            </HStack>
                          </HStack>

                          <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                            <SegmentedControl
                              size="sm"
                              label={`Format dokumen ${id}`}
                              value={curTab}
                              onChange={(val) =>
                                setDocTabById((prev) => ({
                                  ...prev,
                                  [id]: val === 'json' ? 'json' : 'table',
                                }))
                              }
                            >
                              <SegmentedControlItem value="table" label="Table" />
                              <SegmentedControlItem value="json" label="JSON" />
                            </SegmentedControl>

                            {curTab === 'table' ? (
                              <input
                                type="search"
                                className="dip-native-input"
                                style={{ maxInlineSize: 280 }}
                                value={docFilter}
                                placeholder="Filter field dokumen…"
                                aria-label={`Filter field dokumen ${id}`}
                                onChange={(e) =>
                                  setFieldFilterById((prev) => ({ ...prev, [id]: e.target.value }))
                                }
                              />
                            ) : null}
                          </HStack>

                          {curTab === 'table' ? (
                            <table className="dip-doc-table">
                              <thead>
                                <tr>
                                  <th style={{ inlineSize: 34 }} aria-label="Tipe" />
                                  <th style={{ inlineSize: 240 }}>Field</th>
                                  <th>Value</th>
                                  <th style={{ inlineSize: 180 }}>Aksi</th>
                                </tr>
                              </thead>
                              <tbody>
                                {flatFields.map((f) => {
                                  const canToggle = !isBlockedColumnKey(f.key);
                                  const active = isColumnActive(safeCols, f.key);
                                  return (
                                    <tr key={f.key}>
                                      <td>
                                        <span className="dip-type-glyph">{f.typeGlyph}</span>
                                      </td>
                                      <td className="mono">{f.key}</td>
                                      <td className="mono" style={{ wordBreak: 'break-all' }}>
                                        {f.value}
                                      </td>
                                      <td>
                                        <HStack gap={1} wrap="wrap">
                                          <CopyButton text={f.value} label="Copy" size="sm" />
                                          {canToggle ? (
                                            <Button
                                              size="sm"
                                              variant={active ? 'secondary' : 'ghost'}
                                              label={active ? 'Kolom aktif' : '+ Kolom'}
                                              onClick={() => onToggleColumn(f.key)}
                                            />
                                          ) : null}
                                        </HStack>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          ) : (
                            <pre className="dip-pre">{JSON.stringify(jsonDoc, null, 2)}</pre>
                          )}
                        </VStack>
                      </div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
