import os, sys, tempfile, time
here = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.dirname(here))
from test_unsaved_outputs import load_studio
st = load_studio()
st.CONFIG_PATH = os.path.join(tempfile.mkdtemp(), "c.json")
root = os.path.join(here, "My Game"); st.code_set_workspace(root)
print(st.code_pi_status(), st.shutil.which("pi", path=st._pi_env()["PATH"]))
t = time.time(); r = st.code_pi_start("fake"); print("started in", round(time.time() - t, 1))
i, n = r["id"], r["next"]
st.code_pi_send(i, {"type": "set_thinking_level", "level": "low"}); st.code_pi_send(i, {"type": "prompt", "message": "change it \u00e9"})
end = False
while not end:
    g = st.code_pi_events(i, n); n = g["next"]
    for e in g["events"]:
        print(round(time.time() - t, 1), str(e)[:300].encode("ascii", "replace").decode())
        if e.get("method") == "select": st.code_pi_send(i, {"type": "extension_ui_response", "id": e["id"], "value": "yes"})
        if e["type"] in ("agent_settled", "exit"): end = True
cs = open(os.path.join(root, "Assets", "Scripts", "ClothSetup.cs")).read()
assert "simulate = false" not in cs and os.path.exists(os.path.join(root, "NOTES.md")) and not os.path.exists(os.path.join(root, "Library"))
p = st.pi_run["proc"]; print(st.code_pi_stop()); p.wait(10); time.sleep(2)
left = os.popen('wmic process where "name=\'node.exe\'" get commandline 2>nul || powershell -c "(Get-CimInstance Win32_Process -Filter \\"name=\'node.exe\'\\").CommandLine"').read()
print(left); assert "--mode" not in left, "Pi is still running"
print("ALL OK")
