import { enabledConnections, modelInfo, modelListFresh, SHORT_NAMES, toolSupport, zeroTokenPrice, type AiChoice, type AiSettings } from '../ai/connections';
import { getApiKey, useKeys } from '../ai/keyStore';
import { isReady } from './AiConnections';
import Combobox, { type ComboOption } from './Combobox';
import ProviderLogo from './ProviderLogo';

const ACRONYMS = new Set(['gpt', 'glm', 'oss', 'ai', 'llm', 'qwq', 'r1', 'v3', 'vl', 'tts']);

/**
 * A model id as people say it: "nvidia/nemotron-3.5-lightning:free" →
 * "Nemotron 3.5 Lightning", "claude-sonnet-4-5" → "Claude Sonnet 4.5".
 * The full id stays in the picker's list and tooltip.
 */
export function modelDisplayName(model: string): string {
  const base = (model.split('/').pop() ?? model).replace(/:[a-z-]+$/i, '');
  const words = base.split(/[-_\s]+/).filter(Boolean);
  const out: string[] = [];
  for (const word of words) {
    const prev = out[out.length - 1];
    // "4-5" is a version: 4.5.
    if (/^\d+$/.test(word) && prev && /^\d+(\.\d+)?$/.test(prev) && !/\./.test(prev)) {
      out[out.length - 1] = `${prev}.${word}`;
      continue;
    }
    out.push(ACRONYMS.has(word.toLowerCase()) ? word.toUpperCase() : /^[a-z]/.test(word) ? `${word[0]!.toUpperCase()}${word.slice(1)}` : word);
  }
  return out.join(' ') || model;
}

const SEP = '\u0000';

type Props = {
  ai: AiSettings;
  value: AiChoice | null;
  onChange: (choice: AiChoice) => void;
  onManage: () => void;
  /** Open the list upwards (the chat box sits at the bottom of its panel). */
  up?: boolean;
};

/**
 * Every registered model, grouped by connection and searchable, plus a way
 * to add more. Only what changes how the chat behaves is shown: whether the
 * model can use tools. A recent catalogue can also identify zero token cost;
 * cached/unlisted models remain selectable but are not verified.
 */
export default function ModelPicker({ ai, value, onChange, onManage, up }: Props) {
  useKeys();
  const current = value ? `${value.connectionId}${SEP}${value.model}` : '';
  const options: ComboOption[] = enabledConnections(ai).flatMap((c) => {
    const kind = SHORT_NAMES[c.type];
    const name = c.name === kind ? c.name : `${c.name} · ${kind}`;
    const group = isReady(c, getApiKey(c.id)) ? name : `${name} (not set up)`;
    const picked = c.picked.includes(value?.model ?? '') || value?.connectionId !== c.id ? c.picked : [...c.picked, value.model];
    // The connection's default first, then the rest in the order they were picked.
    const models = [...new Set([c.defaultModel, ...picked])].filter((m) => picked.includes(m));
    const fresh = modelListFresh(c);
    return models.map((m) => ({
      value: `${c.id}${SEP}${m}`,
      label: m,
      group,
      badges: [...(toolSupport(c, m) ? ['tools'] : []), ...(fresh && zeroTokenPrice(modelInfo(c, m)) ? ['zero token cost'] : [])],
      hint: !modelInfo(c, m) ? (fresh ? 'Not in latest list' : 'Unverified model') : !fresh ? 'Cached model' : undefined,
      display: modelDisplayName(m),
      detail: `${c.name} › ${m}`,
      icon: <ProviderLogo id={c.type} size={16} />
    }));
  });
  return (
    <Combobox
      className="model-combo"
      label="Model"
      options={options}
      value={current}
      placeholder="Choose a model"
      onChange={(next) => {
        const [connectionId, model] = next.split(SEP);
        if (connectionId && model) onChange({ connectionId, model });
      }}
      action={{ label: 'Add or manage models…', run: onManage }}
      up={up}
    />
  );
}
