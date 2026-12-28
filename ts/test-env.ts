// Fixtures opt into agent identity explicitly. Keep the invoking session out of child CLIs.
for (const key of [
  'HB_BOT','HB_CHAT','HB_WORKER_RUN','HC_TERMINAL_ID','CODEX_THREAD_ID','CODEX_TOOL_CALL_ID',
  'CODEX_SESSION_ID','CLAUDECODE','CLAUDE_CODE_ENTRYPOINT','GEMINI_CLI',
]) delete process.env[key]
