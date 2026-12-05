import importlib.util
import os
import socket
import sys
import threading
import time
import bpy

ADDON_PATH = '/var/lib/openbot/.local/share/mcp-for-blender/lib/python3.12/site-packages/blender_mcp/bundled/addon.py'
HOST = os.environ.get('BLENDER_HOST', '127.0.0.1')
PORT = int(os.environ.get('BLENDER_PORT', '9881'))

spec = importlib.util.spec_from_file_location('blender_mcp', ADDON_PATH)
addon = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = addon
spec.loader.exec_module(addon)
addon.register()

server = addon.BlenderMCPServer(host=HOST, port=PORT)
bpy.types.blendermcp_server = server
server.socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server.socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
server.socket.bind((server.host, server.port))
server.socket.listen(8)
server.running = True
server.server_thread = threading.Thread(target=server._server_loop, args=(server.socket,), daemon=True)
server.server_thread.start()
print(f'HEADLESS_BLENDER_MCP_READY {HOST}:{PORT}', flush=True)

try:
    while server.running:
        server._drain_timer()
        time.sleep(0.025)
finally:
    server.socket.close()
