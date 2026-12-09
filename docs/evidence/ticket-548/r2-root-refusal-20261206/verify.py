#!/usr/bin/env python3
import pathlib,json,hashlib,re,sys
P=pathlib.Path(__file__).resolve().parent;H=re.compile(r'(?:sha256:)?[0-9a-f]{64}\Z')
def need(v,m):
 if not v:raise ValueError(m)
def pairs(x):
 d={}
 for k,v in x:need(k not in d,'duplicate key');d[k]=v
 return d
def load(n):return json.loads((P/n).read_text(),object_pairs_hook=pairs)
def sh(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def run():
 need({x.name for x in P.iterdir()}=={'README.md','verify.py','observation.json','derivations.json'} and all(x.is_file() and not x.is_symlink() for x in P.iterdir()),'file set')
 d=load('derivations.json');need(d['schema']=='pupu548-r2-root-refusal-v1' and sh(P/'derivations.json')==LEDGER_SHA and len(d['records'])==5,'ledger')
 for x in d['records']:
  need(set(x)=={'source','source_sha256','output','output_sha256','transformation'} and x['source'].startswith('<ARCHIVE>/') and H.fullmatch(x['source_sha256']) and x['output']=='observation.json' and x['output_sha256']==sh(P/'observation.json'),'record')
 a=load('observation.json');keys={'result','probe_sha256','result_sha256','actual_skills_module_sha256','asar_sha256','sidecar_sha256','wheel_sha256','consumer_pid','bootloader_pid','manifest_digest','full_health_object_retained','runtime_script_checked_full_expected_manifest_before_cases','rows','control_delegate_count','durable_events','consumer_exited','port_closed','consumer_start','positive','origins'};need(set(a)==keys,'observation fields')
 need(a['result']=='BOUNDED_WRONG_ROOT_AND_STALE_PASS' and a['probe_sha256']=='c1203b5becdcbc4572432f2917ef8770d8b43e3feac0bdfcc7c3bb0acc0f08ca' and a['actual_skills_module_sha256']=='c8800a93d00b2b4346e33d4ea6000abd024ad8f0b2ca83173fb412709730ef34','module/probe')
 need(a['asar_sha256']=='4709a48b84e93b60a28510b08e2f12bef1205b8a0bb59334c8fede7070de3dd1' and a['sidecar_sha256']=='e97584ca04dcbcefb5dcf8b53f1eab3f6a9711c6f8789fa954880b18e4890671' and a['wheel_sha256']=='535530b4d749d3b100c40315cc3cebacdbe2d2446c20fa5fa351b00d92d67b98','pair')
 need(a['consumer_pid']==51196 and a['bootloader_pid']==51189 and a['manifest_digest']=='sha256:3276475f4858206ab532af8ab72a4f77a7b638159ef83af83dec059d60ffe0cd' and a['full_health_object_retained'] is False and a['runtime_script_checked_full_expected_manifest_before_cases'] is True,'consumer scope')
 need(set(a['origins'])=={'unchain','protocol','sqlite'} and {k:v['normalized'] for k,v in a['origins'].items()}=={'unchain':'<EXTRACTION_ROOT>/unchain/__init__.py','protocol':'<EXTRACTION_ROOT>/unchain/runtime/runtime_protocol.py','sqlite':'<EXTRACTION_ROOT>/unchain/persistence/sqlite_v2.py'} and all(set(v)=={'normalized','original_utf8_sha256'} and H.fullmatch(v['original_utf8_sha256']) for v in a['origins'].values()),'origin')
 rows=a['rows'];need(len(rows)==2 and [x['label'] for x in rows]==['wrong-root-B','stale-choice-A'],'row labels')
 for x in rows:need(set(x)=={'label','error','sidecar_prepare_reached','http_status','sidecar_code','delegate_delta','history_unchanged'} and x['error']=='OPENBOX_SKILL_STALE' and x['sidecar_prepare_reached'] is True and x['http_status']==409 and x['sidecar_code']=='skill_stale' and x['delegate_delta']==0 and x['history_unchanged'] is True,'negative row')
 need(a['control_delegate_count']==a['positive']['delegate_count']==1 and set(a['positive'])=={'skill_sha256','inventory_revision','skill_revision','bundle_digest','delegate_count'} and all(H.fullmatch(a['positive'][k]) for k in ['skill_sha256','inventory_revision','skill_revision','bundle_digest']),'positive sentinel')
 need(len(a['durable_events'])==1 and set(a['durable_events'][0])=={'seq','type','hash'} and a['durable_events'][0]['seq']==1 and a['durable_events'][0]['type']=='openbox.skill.prepared' and H.fullmatch(a['durable_events'][0]['hash']) and a['consumer_exited'] is True and a['port_closed'] is True,'history / cleanup')
 sources={x['source'].split('/')[-1]:x['source_sha256'] for x in d['records']};need(sources['result.json']==a['result_sha256'] and sources['probe.cjs']==a['probe_sha256'] and sources['skills.js']==a['actual_skills_module_sha256'],'source joins')
 for f in P.iterdir():
  if f.suffix in {'.json','.md'}:need(not re.search(r'/Users/|/home/|/private/|barrier_token|secretref|authorization',f.read_text(),re.I),'private text')
 print('PASS fixed addendum text, selected joins and bounded observations; no private input or live execution verified')
LEDGER_SHA = '77d6640be459df4b8bcc8e3bef0dc6bec5d2c84c8a2b0b69623739f93ae1b173'
if __name__=='__main__':
 try:run()
 except (ValueError,KeyError,OSError,TypeError,json.JSONDecodeError) as e:print('FAIL:',e,file=sys.stderr);sys.exit(1)
