import { describeModel, enabledConnections, modelBadges, modelInfo, SHORT_NAMES, type AiChoice, type AiSettings } from '../ai/connections';
import { getApiKey, useKeys } from '../ai/keyStore';
import { isReady } from './AiConnections';
import Combobox, { type ComboOption } from './Combobox';

const SEP = '\u0000';

type Props = {
  ai: AiSettings;
  value: AiChoice | null;
  onChange: (choice: AiChoice) => void;
  onManage: () => void;
  /** Open the list upwards (the chat box sits at the bottom of its panel). */
  up?: boolean;
};

/** Every registered model, grouped by connection and searchable, plus a way to add more. */
export default function ModelPicker({ ai, value, onChange, onManage, up }: Props) {
  useKeys();
  const current = value ? `${value.connectionId}${SEP}${value.model}` : '';
  const conn = value ? ai.connections.find((c) => c.id === value.connectionId) : undefined;
  const options: ComboOption[] = enabledConnections(ai).flatMap((c) => {
    const kind = SHORT_NAMES[c.type];
    const name = c.name === kind ? c.name : `${c.name} · ${kind}`;
    const group = isReady(c, getApiKey(c.id)) ? name : `${name} (needs key)`;
    const picked = c.picked.includes(value?.model ?? '') || value?.connectionId !== c.id ? c.picked : [...c.picked, value.model];
    // The connection's default first, then the rest in the order they were picked.
    const models = [...new Set([c.defaultModel, ...picked])].filter((m) => picked.includes(m));
    return models.map((m) => ({ value: `${c.id}${SEP}${m}`, label: m, group, badges: modelBadges(modelInfo(c, m)), display: `${c.name} › ${m}` }));
  });
  return (
    <Combobox
      className="model-combo"
      label="Model"
      options={options}
      value={current}
      placeholder="Choose a model"
      title={conn && value ? describeModel(modelInfo(conn, value.model)) || value.model : undefined}
      onChange={(next) => {
        const [connectionId, model] = next.split(SEP);
        if (connectionId && model) onChange({ connectionId, model });
      }}
      action={{ label: 'Add or manage models…', run: onManage }}
      up={up}
    />
  );
}
