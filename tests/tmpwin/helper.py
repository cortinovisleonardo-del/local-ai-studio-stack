import sys; repo,cfg,ws=sys.argv[1:4]; sys.path[:0]=[repo+'/tests',repo]
from test_unsaved_outputs import load_studio
s=load_studio('--base',repo); s.CONFIG_PATH=cfg; s.code_set_workspace(ws)
from http.server import ThreadingHTTPServer
H=[v for k,v in vars(s).items() if isinstance(v,type) and hasattr(v,'do_POST')][0]
ThreadingHTTPServer(('127.0.0.1',8081),H).serve_forever()
