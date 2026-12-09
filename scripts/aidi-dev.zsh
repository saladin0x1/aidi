#!/bin/zsh
set -euo pipefail

SCRIPT_DIR=${0:A:h}
ROOT=${SCRIPT_DIR:h}
AGENT_DIR="$ROOT/.aidi/agent"
SESSION_DIR="$ROOT/.aidi/sessions"
ENGINE_LAUNCHER="$ROOT/engine/aidi/aidi-dev.sh"

mkdir -p "$AGENT_DIR" "$SESSION_DIR"

# Use the Node runtime currently validated for the source checkout. The engine
# launcher removes supported provider credentials before starting Aïdi.
export PATH="/Users/user/.nvm/versions/node/v22.21.1/bin:$PATH"

exec /bin/bash "$ENGINE_LAUNCHER" \
  --no-env \
  --agent-dir "$AGENT_DIR" \
  --session-dir "$SESSION_DIR" \
  --tools read,grep,find,ls \
  --no-context-files \
  --no-extensions \
  --no-mcp \
  --no-skills \
  --no-prompt-templates \
  --offline \
  --name "Aïdi Fresh"
