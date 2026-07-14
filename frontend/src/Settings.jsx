import { useState } from "react";

export const PROVIDERS = [
  { id: "local", label: "Local (Ollama)", needsKey: false },
  { id: "anthropic", label: "Anthropic (Claude)", needsKey: true },
  { id: "openai", label: "OpenAI", needsKey: true },
  { id: "openrouter", label: "OpenRouter", needsKey: true },
];

export const DEFAULT_MODELS = {
  local: "qwen2.5:7b",
  anthropic: "claude-opus-4-8",
  openai: "gpt-4o-mini",
  openrouter: "openai/gpt-4o-mini",
};

export default function Settings({ config, onSave, onClose }) {
  const [draft, setDraft] = useState(config);
  const needsKey = PROVIDERS.find((p) => p.id === draft.provider)?.needsKey;

  function changeProvider(provider) {
    // Auto-fill the default model for the newly selected provider.
    setDraft((d) => ({ ...d, provider, model: DEFAULT_MODELS[provider] || "" }));
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Settings</h2>

        <label className="field">
          Model provider
          <select value={draft.provider} onChange={(e) => changeProvider(e.target.value)}>
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          Model
          <input
            value={draft.model}
            onChange={(e) => setDraft((d) => ({ ...d, model: e.target.value }))}
            placeholder={DEFAULT_MODELS[draft.provider]}
          />
        </label>

        {needsKey && (
          <label className="field">
            API key
            <input
              type="password"
              value={draft.apiKey}
              onChange={(e) => setDraft((d) => ({ ...d, apiKey: e.target.value }))}
              placeholder="paste your API key"
            />
          </label>
        )}

        <p className="note">
          {needsKey
            ? "Your key is stored only in this browser and sent to the backend to make each request. With a cloud provider, your questions and documents leave your machine."
            : "Runs locally via Ollama — no API key, fully private."}
        </p>

        <div className="modal-actions">
          <button onClick={onClose}>Cancel</button>
          <button
            className="primary"
            onClick={() => {
              onSave(draft);
              onClose();
            }}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
