#!/usr/bin/env python3
"""Check fixed public projections, not the original private archive or live process."""
import json,hashlib,pathlib,re,sys
P=pathlib.Path(__file__).resolve().parent;H=re.compile(r'(?:sha256:)?[0-9a-f]{64}\Z')
def need(v,m):
 if not v:raise ValueError(m)
def pairs(xs):
 d={}
 for k,v in xs:need(k not in d,'duplicate key');d[k]=v
 return d
def load(n):return json.loads((P/n).read_text(),object_pairs_hook=pairs)
def sh(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def verify():
 l=load('derivations.json');need(l['schema']=='pupu548-20261206-projection-v1','schema');need(sh(P/'derivations.json')==LEDGER_SHA,'ledger anchor')
 expected={x['output'] for x in l['records']}|{'derivations.json','local-visual-index.json','schemas.json','README.md','verify.py'}
 need({x.name for x in P.iterdir()}==expected and all(x.is_file() and not x.is_symlink() for x in P.iterdir()),'unexpected/symlink file')
 need(sh(P/'local-visual-index.json')==VISUAL_SHA,'visual index');need(sh(P/'schemas.json')==SCHEMA_SHA,'schema anchor')
 def shape(x):
  if type(x) is dict:return {k:shape(v) for k,v in sorted(x.items())}
  if type(x) is list:return [shape(v) for v in x]
  if x is None:return 'null'
  need(type(x) in {bool,int,float,str},'scalar type');return {bool:'bool',int:'int',float:'float',str:'string'}[type(x)]
 schemas=load('schemas.json');need(set(schemas)=={x.name for x in P.iterdir() if x.suffix=='.json'}-{'schemas.json','derivations.json'},'schema inventory')
 for name,expected_shape in schemas.items():need(shape(load(name))==expected_shape,'recursive schema '+name)
 for f in P.iterdir():
  if f.suffix=='.json':load(f.name)
  if f.suffix in {'.json','.jsonl','.md'}:need(not re.search(r'/Users/|/home/|/private/|barrier_token|secretref|authorization',f.read_text(),re.I),'private text')
 for x in l['records']:
  need(set(x)=={'input','input_sha256','output','output_sha256','transformation'} and x['input'].startswith('<ARCHIVE>/') and H.fullmatch(x['input_sha256']) and pathlib.PurePath(x['output']).name==x['output'],'ledger fields');need(sh(P/x['output'])==x['output_sha256'],'projection digest '+x['output'])
  if x['output'].endswith('-wire.jsonl'):need(x['input_sha256']==x['output_sha256'],'wire original identity')
 c=load('candidate.json');need(c['source_commit']=='8f2a907c5922bfb0259c3796cbc2177600f4842b','source');need(c['executable_sha256']=='ee0d4823da4e482e9eebf84c71831c94d3be0a2e5ebbe306cd191d9ca9f8d6b9' and c['asar_sha256']=='6149f0befbf3547101f9c144e78241e6475e703dd43009cbecc4b709b21b99f4','candidate')
 need(c['sidecar_sha256']=='e97584ca04dcbcefb5dcf8b53f1eab3f6a9711c6f8789fa954880b18e4890671' and c['wheel_sha256']=='535530b4d749d3b100c40315cc3cebacdbe2d2446c20fa5fa351b00d92d67b98','runtime artifacts')
 need(c['runtime_manifest_digest']=='sha256:3276475f4858206ab532af8ab72a4f77a7b638159ef83af83dec059d60ffe0cd','runtime digest')
 asar=load('asar-verification.json');need(asar['header_sha256']=='d922013003e5da1dbd2c674540adc475000b8be36617990117154c732df7d8c9','header');wheel=load('wheel-evidence.json');need(wheel['artifact']['sha256'].removeprefix('sha256:')==c['wheel_sha256'] and wheel['source']['revision']=='4566816ec53aebcccf045d77ec347d8f397691e3','wheel evidence')
 m=load('crypto-proof-manifest.json');need(m==load('mcp-proof-manifest.json')==wheel['runtime_manifest'] and m['manifest_digest']==c['runtime_manifest_digest'],'proof objects')
 host=load('resource-freeze.json')['openbox-host']['sha256'];need(host=='cca5b24469c8f3c0b832383d6de8055722bb145cc2b0bd89983908ac49e5a408','host')
 for label in ['crypto','mcp']:
  z=load('packaged-'+label+'-proof.json');need(z['artifact_sha256']=='sha256:'+c['wheel_sha256'] and z['manifest_digest']==c['runtime_manifest_digest'] and z['frozen'] is True and z['aes_gcm_round_trip'] is True and z['tampered_aad_rejected'] is True,'separate packaged proof');
  if label=='mcp':need(z['binary_sha256']==c['sidecar_sha256'],'MCP proof binary')
 a=load('case-a-live-provenance.json');need(a['observed_live_manifest_digest']==c['runtime_manifest_digest'] and a['matched_virtual_module_count']==13 and a['full_live_manifest_object'] is False,'live provenance boundary');need(load('case-a-counts.json')=={'requests':0,'errors':0,'effects':0},'A counts')
 for case,n in [('a',1),('b',2),('c',2),('d',2)]:
  rs=[load(p.name) for p in P.glob('case-'+case+'-runtime-*.json')];need(len(rs)==n,'runtime count')
  for x in rs:
   need(x['case']==case and x['main_pid']==x['launch_main_pid'] and x['manifest_digest']==c['runtime_manifest_digest'],'live identity')
   need(x['launch_hashes']=={'asar':c['asar_sha256'],'sidecar':c['sidecar_sha256'],'wheel':c['wheel_sha256'],'host':host},'launch identity')
   want={'unchain_file':'<EXTRACTION_ROOT>/unchain/__init__.py','runtime_protocol_file':'<EXTRACTION_ROOT>/unchain/runtime/runtime_protocol.py','sqlite_v2_file':'<EXTRACTION_ROOT>/unchain/persistence/sqlite_v2.py'};need({k:v['normalized'] for k,v in x['origin'].items()}==want and all(set(v)=={'normalized','original_utf8_sha256'} and H.fullmatch(v['original_utf8_sha256']) for v in x['origin'].values()),'origins')
 for case in ['b','d']:
  x=load('case-'+case+'.json');need(x['engine']==('codex' if case=='b' else 'claude') and x['app_exe_sha256']==c['executable_sha256'] and x['asar_sha256']==c['asar_sha256'] and x['sidecar_sha256']==c['sidecar_sha256'] and x['wheel_sha256']==c['wheel_sha256'] and x['runtime_manifest_digest']==c['runtime_manifest_digest'],'case candidate')
  need(x['cold_from_generation']==1 and x['new_generation']==2 and x['first_ledger_entry_preserved'] is True and len(x['run_joins'])==2 and [j['decision'] for j in x['run_joins']]==['allow','deny'] and x['run_joins'][0]['rid_sha256']!=x['run_joins'][1]['rid_sha256'] and x['run_joins'][0]['binding_sha256']!=x['run_joins'][1]['binding_sha256'],'cold decisions')
  need(x['physical_effect']['rows']==1 and x['wire']['barrier']<x['wire']['first_N_request'] and x['wire']['sha256']==sh(P/('case-'+case+'-wire.jsonl')),'wire/effects join')
  rt=[load(f.name) for f in P.glob('case-'+case+'-runtime-*.json')];need({z['main_pid'] for z in rt}==set(x['main_pids']) and {z['consumer_pid'] for z in rt}==set(x['consumer_pids']),'case consumer join')
  need([z['seq'] for z in x['events']]==list(range(1,15)) and all(H.fullmatch(z['sha256']) for z in x['events']),'canonical rows')
 d=load('case-d-pending-settled.json');need(d['preserved_first_10_canonical_and_first_7_wire'] is True and d['case_c_unexpected_allow_remains_unattributed'] is True,'pending join')
 pending=load('case-d-pending.json');settled=load('case-d.json');rows=(P/'case-d-wire.jsonl').read_bytes().splitlines(keepends=True);need(pending['canonical_prefix']==settled['events'][:10] and pending['wire_prefix7_sha256']==hashlib.sha256(b''.join(rows[:7])).hexdigest() and pending['consumer_pid'] in settled['consumer_pids'],'pending actual prefix join');
 derived={x['output']:x['input_sha256'] for x in l['records']};need(d['pending_receipt_sha256']==derived['case-d-pending.json'] and d['settled_receipt_sha256']==derived['case-d.json'],'pending source hashes')
 pre=load('case-c-pre.json');div=load('case-c-divergence.json');rec=load('case-c-recovery.json');need(pre['effects']==1 and div['effects']==2 and div['verdict']=='CLAUDE_RESTART_MATCH_DENY_CELL_NOT_MET' and div['allow_source']=='UNRESOLVED_FROM_CANONICAL_ALONE' and div['same_native_sid'] and div['new_binding'],'case C classification');need(div['initial_canonical_prefix_preserved'] and div['events'][:7]==pre['canonical_prefix'] and div['wire_sha256']==sh(P/'case-c-wire.jsonl'),'case C prefix');need(rec['sidecar_pid']!=pre['consumer_pid'],'C new consumer');need(pre['first_wire_prefix_sha256']==hashlib.sha256(b''.join((P/'case-c-wire.jsonl').read_bytes().splitlines(keepends=True)[:4])).hexdigest(),'C wire prefix');need(load('later-source-tests.json')=={'success':True,'numPassedTests':14,'numFailedTests':0,'numPendingTests':0,'numTotalTests':14,'qualification':'SOURCE_ONLY_NOT_IN_8F_PACKAGED_CANDIDATE'},'later source tests')
 allowed={'all_counts','auxiliary','body_sha256','call_sha256','catalog','engine','event','monotonic_ns','phase','request_seq','seq','turn','typed_results','user_counts'}
 req={'barrier':{'engine','event','monotonic_ns','phase','seq'},'request':{'all_counts','auxiliary','body_sha256','catalog','engine','event','monotonic_ns','phase','seq','turn','typed_results','user_counts'},'tool_proposal':{'call_sha256','engine','event','monotonic_ns','phase','request_seq','seq','turn'}}
 for case in ['b','c','d']:
  rs=[json.loads(x,object_pairs_hook=pairs) for x in (P/('case-'+case+'-wire.jsonl')).read_text().splitlines()];need(len(rs)==(9 if case=='b' else 8),'wire rows');seen={}
  for r in rs:
   typ=r.get('event');need(typ in req and set(r)==req[typ] and set(r)<=allowed and r['engine']==('codex' if case=='b' else 'claude') and r['phase'] in {'initial','recovery'},'wire schema');need(type(r['seq']) is int and type(r['monotonic_ns']) is int and r['seq']>0 and r['monotonic_ns']>=0 and (not seen or r['seq']>max(seen) and r['monotonic_ns']>=seen[max(seen)]['monotonic_ns']),'wire ordering')
   if typ=='request':
    need(r['turn'] in {'U','N'} and isinstance(r['body_sha256'],str) and H.fullmatch(r['body_sha256']) and type(r['catalog']) is bool and type(r['auxiliary']) is bool,'request')
    for key,keys in [('all_counts',{'F','N','T','U'}),('user_counts',{'U','N'})]:need(type(r[key]) is dict and set(r[key])<=keys and all(type(v) is int and v>=0 for v in r[key].values()),'counter')
    need(r['all_counts'].get('F',0)==0 and type(r['typed_results']) is list and all(isinstance(v,str) and H.fullmatch(v) for v in r['typed_results']),'wire F/results')
   if typ=='tool_proposal':
    q=seen.get(r['request_seq']);need(q is not None and q['event']=='request' and q['turn']==r['turn'] and q['phase']==r['phase'] and H.fullmatch(r['call_sha256']),'proposal edge')
   seen[r['seq']]=r
  barriers=[r for r in rs if r['event']=='barrier'];need(len(barriers)==1 and all(r['seq']>barriers[0]['seq'] for r in rs if r.get('turn')=='N'),'barrier')
 for case in 'abcd':
  zs=[load(f.name) for f in P.glob('case-'+case+'-cleanup-*.json')];need(zs and any(z.get('all_exited') is True or z.get('all_app_exited') is True for z in zs),'app cleanup');need(any('ports_connect_errno' in z and z['ports_connect_errno'] and all(type(x) is int and x!=0 for x in z['ports_connect_errno']) for z in zs),'port cleanup')
 v=load('local-visual-index.json')['records'];need(len(v)==28 and all(x['distribution']=='NOT_INCLUDED_PRIVATE_PATHS' and H.fullmatch(x['sha256']) for x in v),'private visual index')
 print('PASS selected fixed-text integrity and joins; original source, screenshots and live runtime NOT verified')
LEDGER_SHA = '221201e58be0be56563ddfa99275953063e58275fe90d99a36304dd9500054e7'
VISUAL_SHA = 'a57eeb6be184cf2a89dd234e65494731a5822d51d6136c76222166f91da88a60'
SCHEMA_SHA = 'd396329cbffa84450323d687b9a284fc72633e2274c610a095f638ffa22e130f'
if __name__=='__main__':
 try:verify()
 except (ValueError,KeyError,OSError,TypeError,json.JSONDecodeError) as e:print('FAIL:',e,file=sys.stderr);sys.exit(1)
