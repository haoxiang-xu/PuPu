import json,hashlib
from pathlib import Path
D=Path(__file__).parent
base={t['name']:t['inputSchema'] for t in json.loads((D/'core-builder-catalog.json').read_text())['tools']}
rows=[]
for engine in ['codex','claude']:
 file=D/('model-catalog-'+engine+'.json'); raw=file.read_bytes();tools=json.loads(raw)['tools']
 if engine=='codex':tools=[t for namespace in tools for t in namespace.get('tools',[])]
 actual={t['name'].removeprefix('mcp__pupu_tools__'):t.get('input_schema',t.get('parameters')) for t in tools}
 assert actual==base,(engine,list(actual))
 rows.append({'engine':engine,'tool_names':sorted(actual),'schemas_match_actual_executor':True,'source_sha256':hashlib.sha256(raw).hexdigest()})
(D/'catalog-proof.json').write_text(json.dumps({'scope':'actual native CLI model-facing catalog; not raw MCP initialize/list packet capture','results':rows},indent=2))
print('both native catalogs contain the exact five executor input schemas')
