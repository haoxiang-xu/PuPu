# Isolated local responder from OpenBox's pinned question + tool test.
import ast, hashlib, json, sys
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
src = Path(sys.argv[1]).read_bytes()
assert hashlib.sha256(src).hexdigest()=='8fe2381d38d7668d325ac0452ec300bfefca5a0d8967aa1b5e191e7d8cce393f'
engine=sys.argv[2]
assert engine in ('codex','claude')
observed=[]
src = src.decode().replace('read_fixture','write').replace("{'text':'abc'}","{'path':sys.argv[3] + '/' +str(user)+'.txt','content':'approved-'+str(user)}")
matcher=[x for x in ast.walk(ast.parse(src)) if isinstance(x,ast.ClassDef) and x.name=='Model']
assert len(matcher)==1
exec(compile(ast.Module(body=matcher,type_ignores=[]),'pinned-loopback-handler','exec'))
NativeModel=Model
class ObservedModel(NativeModel):
    def do_POST(self):
        super().do_POST()
        tools=[t for body in observed for t in body.get('tools',[])]
        selected=list({t.get('name',json.dumps(t)):t for t in tools if 'pupu_tools' in json.dumps(t)}.values())
        Path(__file__).with_name('model-catalog-'+engine+'.json').write_text(json.dumps({'engine':engine,'source':'actual native CLI request to isolated loopback responder','tools':selected},indent=2))
http=ThreadingHTTPServer(('127.0.0.1',0),ObservedModel)
print(http.server_port,flush=True)
http.serve_forever()
