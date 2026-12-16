#!/usr/bin/env python3
"""Offline integrity and selected recorded joins; no private archive or process replay."""
import pathlib,json,hashlib,re,sys
P=pathlib.Path(__file__).resolve().parent;H=re.compile(r'(?:sha256:)?[0-9a-f]{64}\Z')
def need(v,m):
 if not v:raise ValueError(m)
def pairs(xs):
 d={}
 for k,v in xs:need(k not in d,'duplicate key');d[k]=v
 return d
def load(n):return json.loads((P/n).read_text(),object_pairs_hook=pairs)
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def shape(x):
 if type(x) is dict:return {k:shape(v) for k,v in sorted(x.items())}
 if type(x) is list:return [shape(v) for v in x]
 if x is None:return 'null'
 need(type(x) in {bool,int,float,str},'type');return {bool:'bool',int:'int',float:'float',str:'string'}[type(x)]
def verify():
 l=load('derivations.json');need(l['schema']=='pupu548-r2-evidence-v1' and sha(P/'derivations.json')==LEDGER_SHA,'ledger')
 expected={x['public'] for x in l['records']}|{'derivations.json','private-visual-hash-index.json','schemas.json','verify.py','README.md'}
 need({x.name for x in P.iterdir()}==expected and all(x.is_file() and not x.is_symlink() for x in P.iterdir()),'file set')
 need(sha(P/'schemas.json')==SCHEMA_SHA and sha(P/'private-visual-hash-index.json')==VISUAL_SHA,'schema/visual anchors')
 for f in P.iterdir():
  if f.suffix=='.json':load(f.name)
  if f.suffix in {'.json','.jsonl','.md'}:need(not re.search(r'/Users/|/home/|/private/|barrier_token|secretref|authorization',f.read_text(),re.I),'private text')
 sc=load('schemas.json');need(set(sc)=={x.name for x in P.iterdir() if x.suffix=='.json'}-{'schemas.json','derivations.json'},'schema inventory')
 for name,expected_shape in sc.items():need(shape(load(name))==expected_shape,'recursive schema '+name)
 for x in l['records']:
  need(set(x)=={'source','source_sha256','public','public_sha256','transformation'} and x['source'].startswith('<ARCHIVE>/') and H.fullmatch(x['source_sha256']) and pathlib.PurePath(x['public']).name==x['public'],'ledger fields');need(sha(P/x['public'])==x['public_sha256'],'projection digest')
  if x['public'].endswith('.jsonl'):need(x['source_sha256']==x['public_sha256'],'wire byte identity')
 c=load('candidate.json');need(c['source']=='f51d462aa2d4fb0065d0e7227708f1ff222c327f' and c['asar_sha256']=='4709a48b84e93b60a28510b08e2f12bef1205b8a0bb59334c8fede7070de3dd1' and c['asar_header_string_sha256']=='45b46203a7df02bab28c76d1282c5c6616cdfe9fce6a6ddf9564e4b0aac0f56d','candidate');need(c['sidecar_sha256']=='e97584ca04dcbcefb5dcf8b53f1eab3f6a9711c6f8789fa954880b18e4890671' and c['wheel_sha256']=='535530b4d749d3b100c40315cc3cebacdbe2d2446c20fa5fa351b00d92d67b98','runtime pair')
 ack=load('ack-input.json');need(ack['source']==c['source'] and ack['asar']==c['asar_sha256'] and ack['sidecar']==c['sidecar_sha256'] and ack['wheel']==c['wheel_sha256'] and ack['host']=='cca5b24469c8f3c0b832383d6de8055722bb145cc2b0bd89983908ac49e5a408','ACK fixed inputs');wheel=load('wheel-evidence.json');m=load('crypto-manifest.json');need(m==load('mcp-manifest.json')==wheel['runtime_manifest'] and m['manifest_digest']=='sha256:3276475f4858206ab532af8ab72a4f77a7b638159ef83af83dec059d60ffe0cd' and wheel['artifact']['sha256'].removeprefix('sha256:')==c['wheel_sha256'],'manifest proof')
 for label in ['codex-skill-initial','codex-skill-recovery','claude-skill-initial']:
  x=load(label+'-consumer.json');need(x['r2_source']==c['source'] and x['observed_digest']==m['manifest_digest'] and x['live_full_manifest_object_observed'] is False and len(x['modules'])==13,'live consumer scope')
  for v in x['modules'].values():need(set(v)=={'origin_suffix','source_sha256','compiled_equal_options'} and H.fullmatch(v['source_sha256']) and v['compiled_equal_options'] and not v['origin_suffix'].startswith('/') and '..' not in v['origin_suffix'].split('/'),'module mapping')
 need(ack['runtime_manifest']==m['manifest_digest'],'ACK manifest')
 for phase in ['initial','recovery']:
  x=load('codex-skill-'+phase+'-consumer.json');rt=[load(f.name) for f in P.glob('codex-runtime-*.json')];hit=[z for z in rt if z['consumer_pid']==x['sidecar_pid']];need(len(rt)==2 and len(hit)==1 and hit[0]['main_pid']==x['main_pid']==hit[0]['launch_main_pid'] and hit[0]['runtime_input_sha256']==x['runtime_sha256'] and hit[0]['launch_input_sha256']==x['launch_sha256'] and hit[0]['manifest_digest']==m['manifest_digest'],'Codex live report join');need(hit[0]['launch_hashes']=={'asar':c['asar_sha256'],'host':ack['host'],'sidecar':c['sidecar_sha256'],'wheel':c['wheel_sha256']},'Codex launch pair');need({k:v['normalized'] for k,v in hit[0]['origins'].items()}=={'unchain_file':'<EXTRACTION_ROOT>/unchain/__init__.py','runtime_protocol_file':'<EXTRACTION_ROOT>/unchain/runtime/runtime_protocol.py','sqlite_v2_file':'<EXTRACTION_ROOT>/unchain/persistence/sqlite_v2.py'},'Codex origins')
 u=load('codex-pre-cold.json');n=load('codex-N-pending.json');s=load('codex-settled.json');t=load('codex-stale.json');cl=load('codex-final-cleanup.json')
 need(u['decision']=='allow' and u['effects']==n['effects']==s['effect_count']==1 and u['effect_sha256']==n['effect_sha256']==s['effect_sha256']==t['effect_sha256'],'effect continuity')
 need(u['events']==s['events'][:8] and [[x['seq'],x['type'],x['sha256']] for x in s['events'][:12]]==n['events'] and t['events'][:16]==s['events'] and [(z['seq'],z['type']) for z in t['events'][16:]]==[(17,'user.message'),(18,'openbox.run.failed')],'canonical prefix')
 need(u['sid_sha256']==s['native_sid_sha256'] and u['run_sha256']==s['joins'][0]['rid_sha256'] and s['joins'][0]['rid_sha256']!=s['joins'][1]['rid_sha256'] and s['joins'][0]['binding_sha256']!=s['joins'][1]['binding_sha256'],'same session new run')
 need(s['skill_file_sha256']==u['skill_source_sha256']==t['restored_source_sha256'] and t['original_skill_choice_preserved'] is True and t['wire_sha256']==s['wire_sha256'] and cl['ports_refused'] is True,'stale / cleanup')
 wire=(P/'codex-wire.jsonl').read_bytes().splitlines(keepends=True);need(len(wire)==s['wire_rows']==9 and sha(P/'codex-wire.jsonl')==s['wire_sha256'] and hashlib.sha256(b''.join(wire[:4])).hexdigest()==u['wire_sha256'] and hashlib.sha256(b''.join(wire[:7])).hexdigest()==n['wire_sha256'],'wire prefix')
 rows=[json.loads(r,object_pairs_hook=pairs) for r in wire];allowed={'all_counts','auxiliary','body_sha256','call_sha256','catalog','engine','event','monotonic_ns','phase','request_seq','seq','skill','turn','typed_results','user_counts'};req={'barrier':{'engine','event','monotonic_ns','phase','seq'},'request':{'all_counts','auxiliary','body_sha256','catalog','engine','event','monotonic_ns','phase','seq','turn','typed_results','user_counts'},'tool_proposal':{'call_sha256','engine','event','monotonic_ns','phase','request_seq','seq','turn'}};seen={}
 for r in rows:
  ty=r.get('event');need(ty in req and set(r)==req[ty]|({'skill'} if 'skill' in r else set()) and set(r)<=allowed and r['engine']=='codex' and r['phase'] in {'initial','recovery'},'wire schema');need(type(r['seq']) is int and type(r['monotonic_ns']) is int and (not seen or r['seq']>max(seen) and r['monotonic_ns']>=seen[max(seen)]['monotonic_ns']),'wire order')
  if ty=='request':
   need(r['turn'] in {'U','N'} and H.fullmatch(r['body_sha256']) and type(r['catalog']) is bool and type(r['auxiliary']) is bool and r['all_counts'].get('F',0)==0,'request');
   for key,allowed_keys in [('all_counts',{'F','N','T','U'}),('user_counts',{'U','N'})]:need(type(r[key]) is dict and set(r[key])<=allowed_keys and all(type(v) is int and v>=0 for v in r[key].values()),'counter')
   need(type(r['typed_results']) is list and all(isinstance(v,str) and H.fullmatch(v) for v in r['typed_results']),'results')
  if 'skill' in r:
   v=r['skill'];need(set(v)=={'bundle_digest','current_projection_count','current_projection_sha256','historical_projection_count','skill_revision'} and all(type(v[k]) is int and v[k]>=0 for k in ['current_projection_count','historical_projection_count']) and all(v[k] is None or isinstance(v[k],str) and H.fullmatch(v[k]) for k in ['bundle_digest','current_projection_sha256','skill_revision']),'skill')
  if ty=='tool_proposal':
   q=seen.get(r['request_seq']);need(q is not None and q['event']=='request' and q['turn']==r['turn'] and q['phase']==r['phase'] and H.fullmatch(r['call_sha256']),'proposal')
  seen[r['seq']]=r
 need([r['seq'] for r in rows if r['event']=='barrier']==[s['barrier']] and s['barrier']<s['first_N_request'],'barrier')
 t_codex=t
 a=load('claude-control-U-pending.json');b=load('claude-control-pre-cold.json');n=load('claude-control-N-pending.json');z=load('claude-control-settled.json');t=load('claude-control-stale.json')
 need(a['effects']==0 and b['effects']==n['effects']==z['effect_count']==1 and b['effect_sha256']==n['effect_sha256']==z['effect_sha256']==t['effect_sha256'],'Claude effect continuity')
 need(a['events']==b['events'][:4] and b['events']==z['events'][:8] and n['events']==z['events'][:12] and t['events'][:16]==z['events'] and [(v[0],v[1]) for v in t['events'][16:]]==[(17,'user.message'),(18,'openbox.run.failed')],'Claude event continuity')
 need(b['sid_sha256']==n['native_sid_sha256']==z['same_native_sid_sha256'] and n['same_sid'] is True and [x['decision'] for x in z['run_joins']]==['allow','deny'] and z['run_joins'][0]['rid_sha256']==b['rid_sha256'] and z['run_joins'][1]['rid_sha256']==n['new_rid_sha256'] and z['run_joins'][0]['rid_sha256']!=z['run_joins'][1]['rid_sha256'] and z['run_joins'][0]['binding_sha256']!=z['run_joins'][1]['binding_sha256'],'Claude SID/decision')
 need(t['original_skill_choice_preserved'] is True and t['restored_source_sha256']==b['skill_source_sha256'] and t['wire_sha256']==z['wire_sha256'] and z['prior_unexpected_allow_remains_unattributed'] is True,'Claude stale / anomaly')
 raw=(P/'claude-control-wire.jsonl').read_bytes().splitlines(keepends=True);need(len(raw)==z['wire_rows']==8 and sha(P/'claude-control-wire.jsonl')==z['wire_sha256'] and hashlib.sha256(b''.join(raw[:3])).hexdigest()==a['wire_sha256'] and hashlib.sha256(b''.join(raw[:4])).hexdigest()==b['wire_sha256'] and hashlib.sha256(b''.join(raw[:7])).hexdigest()==n['wire_sha256'],'Claude wire prefixes')
 cr=[json.loads(x,object_pairs_hook=pairs) for x in raw];seen={}
 for r in cr:
  ty=r.get('event');need(ty in req and set(r)==req[ty]|({'skill'} if 'skill' in r else set()) and set(r)<=allowed and r['engine']=='claude' and r['phase'] in {'initial','recovery'},'Claude wire schema');need(type(r['seq']) is int and type(r['monotonic_ns']) is int and (not seen or r['seq']>max(seen) and r['monotonic_ns']>=seen[max(seen)]['monotonic_ns']),'Claude wire order')
  if ty=='request':
   need(r['turn'] in {'U','N'} and H.fullmatch(r['body_sha256']) and type(r['catalog']) is bool and type(r['auxiliary']) is bool and r['all_counts'].get('F',0)==0,'Claude request')
   for key,keys in [('all_counts',{'F','N','T','U'}),('user_counts',{'U','N'})]:need(type(r[key]) is dict and set(r[key])<=keys and all(type(v) is int and v>=0 for v in r[key].values()),'Claude counter')
   need(type(r['typed_results']) is list and all(isinstance(v,str) and H.fullmatch(v) for v in r['typed_results']),'Claude results')
  if 'skill' in r:
   v=r['skill'];need(set(v)=={'bundle_digest','current_projection_count','current_projection_sha256','historical_projection_count','skill_revision'} and all(type(v[k]) is int and v[k]>=0 for k in ['current_projection_count','historical_projection_count']) and all(v[k] is None or isinstance(v[k],str) and H.fullmatch(v[k]) for k in ['bundle_digest','current_projection_sha256','skill_revision']),'Claude Skill schema')
  if ty=='tool_proposal':
   q=seen.get(r['request_seq']);need(q is not None and q['event']=='request' and q['turn']==r['turn'] and q['phase']==r['phase'] and H.fullmatch(r['call_sha256']),'Claude proposal')
  seen[r['seq']]=r
 need([r['seq'] for r in cr if r['event']=='barrier']==[z['barrier_seq']] and z['barrier_seq']<z['first_nonaux_N_seq'],'Claude barrier')
 for phase in ['initial','recovery']:
  x=load('claude-control-'+phase+'-bytecode.json');rt=[load(f.name) for f in P.glob('claude-control-runtime-*.json')];hit=[y for y in rt if y['consumer_pid']==x['sidecar_pid']];need(x['r2_source']==c['source'] and x['observed_digest']==m['manifest_digest'] and x['live_full_manifest_object_observed'] is False and len(x['modules'])==13 and len(rt)==2 and len(hit)==1,'Claude consumer provenance');need(hit[0]['main_pid']==x['main_pid']==hit[0]['launch_main_pid'] and hit[0]['runtime_input_sha256']==x['runtime_sha256'] and hit[0]['launch_input_sha256']==x['launch_sha256'] and hit[0]['manifest_digest']==m['manifest_digest'],'Claude actual report');need(hit[0]['launch_hashes']=={'asar':c['asar_sha256'],'host':ack['host'],'sidecar':c['sidecar_sha256'],'wheel':c['wheel_sha256']},'Claude package');need({k:v['normalized'] for k,v in hit[0]['origins'].items()}=={'unchain_file':'<EXTRACTION_ROOT>/unchain/__init__.py','runtime_protocol_file':'<EXTRACTION_ROOT>/unchain/runtime/runtime_protocol.py','sqlite_v2_file':'<EXTRACTION_ROOT>/unchain/persistence/sqlite_v2.py'},'Claude origins')
  for v in x['modules'].values():need(set(v)=={'origin_suffix','source_sha256','compiled_equal_options'} and H.fullmatch(v['source_sha256']) and v['compiled_equal_options'] and not v['origin_suffix'].startswith('/') and '..' not in v['origin_suffix'].split('/'),'Claude module')
 for phase in ['cold-exit','final-app-exit']:
  q=load('claude-control-'+phase+'.json');need(q['all_absent'] is True and len(q['owned_pids'])==8,'Claude owned exit')
 q=load('claude-control-final-ports.json');need(q['absent'] is True and q['fixture_pid']==44722 and len(q['port_connect_errno'])==2 and all(type(v) is int and v!=0 for v in q['port_connect_errno']),'Claude fixture exit')
 r=load('stale-refusal-comparison.json');need(r['same_refusal_text'] is True and r['codex_wire_unchanged_sha256']==t_codex['wire_sha256'] and r['claude_wire_unchanged_sha256']==t['wire_sha256'] and r['codex_effect_unchanged_sha256']==t_codex['effect_sha256'] and r['claude_effect_unchanged_sha256']==t['effect_sha256'],'stale refusal equality');
 for e in ['codex','claude']:
  a=load(e+'-ack.json');need(a['result']=='BOUNDED_PARSED_ACK_PASS' and len(a['generations'])==2 and a['listeners_closed'] is True and a.get('effects',a.get('effect_count'))==0,'ACK outcome')
 z=load('claude-initial-unexpected-allow.json');need(z['status']=='UNEXPECTED_ALLOW_UNATTRIBUTED' and z['decision']=='allow' and z['effects']==1 and z['operator_report']=='MOUSE_SEND_NO_U_APPROVAL_RECORDED_ACTOR_UNRESOLVED' and z['host_approval_record']['actor'] is None,'unattributed Claude initial')
 need(z['consumer_pid']==load('claude-skill-initial-consumer.json')['sidecar_pid'],'Claude consumer join')
 v=load('private-visual-hash-index.json');need(all(x['distribution']=='NOT_INCLUDED_PRIVATE_PATHS' and H.fullmatch(x['sha256']) for x in v['records']),'private visuals')
 print('PASS selected R2 frozen text joins; original private inputs and live runtime NOT verified')
LEDGER_SHA = 'e87613942d7950b17bb4e689366553571d48bc7f8de0ca18ea6a6fbf883019be'
SCHEMA_SHA = 'cfe1fc76d0b22256e9bbf78dc60a8b4322c6d963b3e671c362c76d17d52c5cda'
VISUAL_SHA = '25ffc2bd83873141ddc0dc5174d14b109405f2eca4616338b140d57626391e8a'
if __name__=='__main__':
 try:verify()
 except (ValueError,KeyError,OSError,TypeError,json.JSONDecodeError) as e:print('FAIL:',e,file=sys.stderr);sys.exit(1)
