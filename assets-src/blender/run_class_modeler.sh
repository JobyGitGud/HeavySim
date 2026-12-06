#!/usr/bin/env bash
set -euo pipefail

CLASS_ID="$1"
CLASS_TITLE="$2"
PORT="$3"
MODEL="${BLENDER_MODEL:-gpt-6.2-astra}"
EFFORT="${BLENDER_EFFORT:-medium}"
REPO="/var/lib/openbot/OpenBot/Shared/workspace/heavysim/HeavySim"
CLASS_DIR="$REPO/assets-src/blender/classes/$CLASS_ID"
MCP_BIN="/var/lib/openbot/.local/share/mcp-for-blender/bin/mcp-for-blender"
VENV_BIN="/var/lib/openbot/.local/share/mcp-for-blender/bin"
MEASURE_BIN="/var/lib/openbot/.codex/skills/blender-3d-modeling/scripts/measure_render.py"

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
  -m "$MODEL" \
  -c model_reasoning_effort="$EFFORT" \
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
Follow the installed \`blender-3d-modeling\` skill strictly while using the headless Blender MCP connected on port $PORT to model this HeavySim character ($CLASS_TITLE) and its separate primary weapon prop in a second Blender scene, matching the attached orthographic A-pose sheet (${CLASS_ID}_apose.jpg), 3-view turnaround sheet (${CLASS_ID}_turnaround.jpg), and the 1960s painterly industrial-desert art direction of arena-art.webp and hero-art.webp.

Required modeling sequence:
1. Numbers before geometry: write \`work/parts.json\` first listing measured part bounds in cm (height, width, depth, parent attachment, and weapon sub-parts) with empty hands in a clean symmetrical A-pose, facing -Y with feet at Z=0.
2. Gray-clay silhouette lock first: deform continuous sculpted clay meshes (never stack bare primitives for organic anatomy). Render synchronized Front, Side, Rear, and 3/4 gray-clay viewport previews into \`work/${CLASS_TITLE}_clay.png\` and match proportions/silhouette before any color or shading.
3. Materials and details second: only after the gray silhouette matches, apply painterly materials, cloth folds, fitted straps/gear, stitching, and clean UV-projected facial likeness from ${CLASS_ID}_apose.jpg. Split logical parts cleanly (head, torso, arms, hands, legs, coat/gear) so downstream rigging can assign 0% arm weight to torso/coat and 100% hand weight to hands.
4. Safety and hygiene: if any MCP call times out, inspect existing scene objects before retrying so no duplicate geometry is created. Cap visual refinement loops at 3 rounds. Do NOT rig or export glTF in this pass. Write zero explanatory source comments in any saved Python files.

Save the final editable Blender file (static A-pose character in main scene, separate weapon prop in second scene) to \`outputs/${CLASS_TITLE}.blend\`, a front-only clean render on flat dark background to \`outputs/${CLASS_TITLE}_front.png\`, and the multi-view inspection sheet (Front, Side Profile, Rear, Close-Up Portrait/Head, Separate Weapon Prop) to \`outputs/${CLASS_TITLE} Preview.png\`.
PROMPT

if [ -x "$MEASURE_BIN" ] && [ -f "$CLASS_DIR/outputs/${CLASS_TITLE}_front.png" ]; then
  python3 "$MEASURE_BIN" \
    --reference "$CLASS_DIR/${CLASS_ID}_apose.jpg" \
    --render "$CLASS_DIR/outputs/${CLASS_TITLE}_front.png" \
    >"$CLASS_DIR/outputs/${CLASS_TITLE}.metrics.json" || true
fi

if [ -f "$CLASS_DIR/outputs/${CLASS_TITLE} Preview.png" ]; then
  METRICS_JSON="(not generated)"
  if [ -f "$CLASS_DIR/outputs/${CLASS_TITLE}.metrics.json" ]; then
    METRICS_JSON="$(cat "$CLASS_DIR/outputs/${CLASS_TITLE}.metrics.json")"
  fi
  env -u OPENAI_API_KEY -u ANTHROPIC_API_KEY codex exec \
    -m "$MODEL" \
    -c model_reasoning_effort="$EFFORT" \
    -c approval_policy="never" \
    -s read-only \
    -C "$CLASS_DIR" \
    -i "$CLASS_DIR/${CLASS_ID}_apose.jpg" \
    -i "$CLASS_DIR/${CLASS_ID}_turnaround.jpg" \
    -i "$CLASS_DIR/outputs/${CLASS_TITLE} Preview.png" \
    -o "$CLASS_DIR/outputs/${CLASS_TITLE}.critic.md" \
    - <<CRITIC
You are a fresh independent 3D art critic who did NOT build this model. Compare \`outputs/${CLASS_TITLE} Preview.png\` directly against \`${CLASS_ID}_apose.jpg\` and \`${CLASS_ID}_turnaround.jpg\`.

Automated silhouette metrics:
$METRICS_JSON

Return \`VERDICT: PASS\` or \`VERDICT: FAIL\`, followed by at most 5 concrete defects, each stated with a specific measurement (cm, mm, ratio, or degrees). Do not soften failures or accept floating parts, primitive-looking limbs, or silhouette drift.
CRITIC
fi
