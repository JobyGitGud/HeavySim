#!/usr/bin/env bash
set -euo pipefail

CLASS_ID="$1"
CLASS_TITLE="$2"
PORT="$3"
REPO="/var/lib/openbot/OpenBot/Shared/workspace/heavysim/HeavySim"
CLASS_DIR="$REPO/assets-src/blender/classes/$CLASS_ID"
MCP_BIN="/var/lib/openbot/.local/share/mcp-for-blender/bin/mcp-for-blender"
VENV_BIN="/var/lib/openbot/.local/share/mcp-for-blender/bin"

mkdir -p "$CLASS_DIR/work" "$CLASS_DIR/outputs"
export PATH="$VENV_BIN:/var/lib/openbot/.local/bin:$PATH"
export ALSOFT_DRIVERS=null

BLENDER_PORT="$PORT" blender --background --factory-startup -t 2 \
  --python "$REPO/assets-src/blender/headless_mcp_server.py" \
  >"$CLASS_DIR/work/blender-mcp-server.log" 2>&1 &
BPID=$!

cleanup() {
  kill "$BPID" 2>/dev/null || true
}
trap cleanup EXIT

for _ in $(seq 1 50); do
  if grep -q "HEADLESS_BLENDER_MCP_READY" "$CLASS_DIR/work/blender-mcp-server.log" 2>/dev/null; then
    break
  fi
  sleep 0.2
done

if ! grep -q "HEADLESS_BLENDER_MCP_READY" "$CLASS_DIR/work/blender-mcp-server.log" 2>/dev/null; then
  echo "Headless Blender MCP failed to start on port $PORT" >&2
  cat "$CLASS_DIR/work/blender-mcp-server.log" >&2
  exit 1
fi

env -u OPENAI_API_KEY -u ANTHROPIC_API_KEY codex exec \
  -m gpt-6.2-sol \
  -c model_reasoning_effort="medium" \
  -c approval_policy="never" \
  -c "mcp_servers.blender.command=\"$MCP_BIN\"" \
  -c "mcp_servers.blender.args=[\"--host\",\"127.0.0.1\",\"--port\",\"$PORT\"]" \
  -s workspace-write \
  -C "$CLASS_DIR" \
  -i "$CLASS_DIR/${CLASS_ID}_apose.jpg" \
  -i "$CLASS_DIR/${CLASS_ID}_turnaround.jpg" \
  -i "$REPO/public/images/arena-art.webp" \
  -i "$REPO/public/images/hero-art.webp" \
  - <<PROMPT
Use the Blender MCP (already running headlessly and connected via your \`blender\` MCP server on port $PORT) to fully model this HeavySim character ($CLASS_TITLE) and its separate primary weapon prop in a second Blender scene, matching the attached A-pose sheet (${CLASS_ID}_apose.jpg), 3-view turnaround sheet (${CLASS_ID}_turnaround.jpg), and the bold 1960s painterly industrial-desert art direction of the attached HeavySim website North Star artwork (arena-art.webp and hero-art.webp).

Focus 100% on modeling quality, heroic proportions, sculpted cloth folds, fitted straps/gear, stitching, rich painterly material shading, and accurate facial likeness (if the face is visible, sculpt a smooth high-res head mesh and UV-project/blend a clean crop of the front concept art face from ${CLASS_ID}_apose.jpg onto the face; PIL is available via \`python\` on PATH). Keep the character in a clean symmetrical A-pose matching the turnaround. Do NOT rig or export glTF yet — we handle rigging and game export in a separate pass.

Save the final editable Blender file (with the static A-pose character in the main scene and the separate weapon prop in a second scene) to \`outputs/${CLASS_TITLE}.blend\` and save a crisp multi-view inspection render sheet (Front, Side Profile, Rear, Close-Up Portrait/Head, and Separate Weapon Prop) to \`outputs/${CLASS_TITLE} Preview.png\`. Inspect your renders using Blender MCP and run one polish/refinement pass on cloth folds, gear fit, face/profile likeness, and shading before finishing. Write no explanatory source comments in any saved Python files.
PROMPT
