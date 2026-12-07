import { describeModel, modelInfo, type AiChoice, type AiSettings } from '../ai/connections';
import { getApiKey, useKeys } from '../ai/keyStore';
import { isReady } from './AiConnections';

const MANAGE = '\u0000manage';
const SEP = '\u0000';

type Props = {
  ai: AiSettings;
  value: AiChoice | null;
  onChange: (choice: AiChoice) => void;
  onManage: () => void;
};

/** Every registered model, grouped by connection, plus a way to add more. */
export default function ModelPicker({ ai, value, onChange, onManage }: Props) {
  useKeys();
  const current = value ? `${value.connectionId}${SEP}${value.model}` : '';
  const conn = value ? ai.connections.find((c) => c.id === value.connectionId) : undefined;
  return (
    <select
      className="model-picker"
      aria-label="Model"
      value={current}
      title={conn && value ? describeModel(modelInfo(conn, value.model)) || value.model : undefined}
      onChange={(event) => {
        if (event.target.value === MANAGE) {
          onManage();
          return;
        }
        const [connectionId, model] = event.target.value.split(SEP);
        if (connectionId && model) onChange({ connectionId, model });
      }}
    >
      {!value && <option value="">Choose a model</option>}
      {ai.connections.map((c) => {
        const ready = isReady(c, getApiKey(c.id));
        const models = c.picked.includes(value?.model ?? '') || value?.connectionId !== c.id ? c.picked : [...c.picked, value.model];
        return (
          <optgroup key={c.id} label={ready ? c.name : `${c.name} (needs key)`}>
            {models.map((m) => (
              <option key={m} value={`${c.id}${SEP}${m}`}>
                {m}
              </option>
            ))}
          </optgroup>
        );
      })}
      <option value={MANAGE}>Add or manage models…</option>
    </select>
  );
}
