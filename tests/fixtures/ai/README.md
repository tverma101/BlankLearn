# Recorded AI provider streams

These are small, hand-recorded wire samples for the provider adapters in
`src/client/ai/providers.ts`. They are data, not snapshots, so tests can feed
a stream in any chunk boundaries without editing TypeScript.

Each stream fixture is JSON:

```json
{
  "provider": "openai | anthropic | gemini",
  "description": "What the recording proves.",
  "chunks": ["data: {...}\n\n", "data: [DONE]\n\n"]
}
```

`chunks` are the exact network chunks, in order. A boundary may fall anywhere,
including between `data:` and its payload or inside a `tool_calls.function.arguments`
JSON string. Tests feed them to `streamEvents` as a `ReadableStream`.

Error fixtures (`openai-401.json`, `openai-429.json`) are HTTP responses:

```json
{ "status": 401, "body": { "error": { "message": "..." } } }
```

## Covered today

| Fixture | Covers |
|---|---|
| `openai-text` | text deltas, split `data:` prefix |
| `openai-tool-split` | two parallel calls, arguments split inside a JSON string |
| `openai-malformed-arguments` | truncated argument JSON plus a non-JSON event |
| `openai-401`, `openai-429` | rejected key, rate limit |
| `anthropic-text` | text deltas and `message_stop` |
| `anthropic-tool` | `tool_use` plus split `input_json_delta` |
| `anthropic-overloaded` | streamed overloaded error |
| `gemini-text` | text parts, skipping thought parts |
| `gemini-tool` | whole `functionCall` parts and thought signatures |
| `gemini-blocked` | streamed safety/error body |

## Adding a scenario

1. Capture a real stream once, or copy the provider's documented event shape.
2. Keep only the fields the adapter reads.
3. Cut the chunks where the provider cut them; if you are proving argument
   splitting, cut inside the JSON string.
4. Add the fixture and one assertion in `tests/client/provider-fixtures.test.ts`.
5. Never put a real key in a fixture. Use a placeholder such as
   `sk-test-1234567890abcdef`.
