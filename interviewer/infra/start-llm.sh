#!/bin/zsh
# llama-server for the interviewer, as the Mac Studio runs it (copied from ~/ai-server/start-llm.sh
# on 2026-12-29). Keep the two in step, or point the Mac at this file when step 1.7 makes it a
# LaunchDaemon. The model path and API key come from llm.env (see llm.env.example), outside the
# repo; the absolute default path works without a $HOME, as under a LaunchDaemon.
#
#   --alias interviewer        the model name the agent asks for (LLM_MODEL)
#   -ngl 99 -fa on             every layer on the GPU, flash attention
#   -np 3 -c 24576             3 slots (3 interviews at once), 8192 tokens of context each
#   --cache-type-k/v q8_0      8-bit KV cache: less memory, next to voice-server
#   --cache-reuse 256          reuse the cached system prompt between turns (the warm-up rule)
#   --reasoning-budget 0       no thinking tokens: first words fast
source "${LLM_ENV_FILE:-/Users/matthieumoreau/ai-server/llm.env}"
sleep 5
exec /opt/homebrew/bin/llama-server \
  -m "$MODEL_PATH" \
  --alias interviewer \
  --host 0.0.0.0 --port 8080 \
  --api-key "$LLAMA_API_KEY" \
  -ngl 99 -fa on \
  -np 3 -c 24576 \
  --cache-type-k q8_0 --cache-type-v q8_0 \
  --cache-reuse 256 \
  --reasoning-budget 0 \
  --metrics --no-webui
