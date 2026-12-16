#!/usr/bin/env python3
"""Pure offline verification of this fixed historical text projection."""
import hashlib,json,pathlib,re,sys
P=pathlib.Path(__file__).resolve().parent
SHA=re.compile(r'(?:sha256:)?[0-9a-f]{64}\Z')
def need(v,m):
 if not v:raise ValueError(m)
def sh(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def unique(pairs):
 d={}
 for k,v in pairs:
  need(k not in d,'duplicate JSON key '+k);d[k]=v
 return d
def read(n):return json.loads((P/n).read_text(),object_pairs_hook=unique)
def run():
 ledger=read('ledger.json'); allowed_files={x['public'] for x in ledger['entries']} | {'ledger.json','scope.json','source-inventory.json','README.md','verify.py'}; need({x.name for x in P.iterdir()}==allowed_files and all(x.is_file() and not x.is_symlink() for x in P.iterdir()),'unexpected files or symlink');
 for x in P.iterdir():
  if x.suffix=='.json':read(x.name)
 ledger=read('ledger.json');need(ledger.get('schema')=='pupu548-projections-v2','ledger schema')
 need(sh(P/'ledger.json')==LEDGER_SHA,'ledger anchor')
 need(sh(P/'scope.json')==SCOPE_SHA and sh(P/'source-inventory.json')==INVENTORY_SHA,'scope/inventory anchor')
 for r in ledger['entries']:
  need(set(r)=={'original','original_sha256','public','public_sha256','transformation'},'ledger shape')
  need(SHA.fullmatch(r['original_sha256']) is not None,'source SHA')
  need(pathlib.PurePath(r['public']).name==r['public'],'unsafe filename')
  need(sh(P/r['public'])==r['public_sha256'],'projection SHA '+r['public']);
  if r['public'].endswith('-wire.jsonl'):need(r['public_sha256']==r['original_sha256'],'wire byte identity')
 inv=read('source-inventory.json')['records'];need(len(inv)==51 and all(x['match'] and x['expected_sha256']==x['observed_sha256'] for x in inv),'frozen source inventory')
 scope=read('scope.json');need(scope['production_cold_enabled'] is False,'production state')
 snapkeys={'attested_proposal_parent_seq','consumer_electron_pid','consumer_sidecar_pid','effect_sha256','engine','events','exact_asar','exact_skill_file_sha256','fixture_pid','generation','host_state_sha256','ledger_sha256','manifest','phase','physical_effects','runtime_report_sha256','skill_projections_verified','structured_wire_skill','wheel','wire_sha256'}
 eventkeys={'artifact','bundle_evidence','event_id_sha256','identity','kind','operation_id_sha256','raw_sha256','rid_sha256','seq','skill_choice'}
 kinds={'assistant.message','host.started','openbox.run.failed','openbox.skill.prepared','openbox.tool.call','openbox.tool.result','tool.approval','tool.decision','user.message'}
 for name in ledger['snapshot_files']:
  x=read(name);need(set(x)<=snapkeys and x['engine'] in {'codex','claude'} and x['phase'] in {'N-approval','N-settled','U-approval','U-pending','F-settled','N-pending','U-settled'},'snapshot schema');need(set(x['generation'])<={'generation','identity_digest','run_id','seq'},'generation schema')
  for event in x['events']:
   need(set(event)<=eventkeys and event.get('kind') in kinds and type(event.get('seq')) is int and event['seq']>0 and SHA.fullmatch(event.get('raw_sha256','')) is not None,'event schema')
   for k in ['event_id_sha256','operation_id_sha256','rid_sha256']:
    if k in event:need(isinstance(event[k],str) and SHA.fullmatch(event[k]),'event ID')
   for k,ks in {'artifact':{'byte_length','sha256'},'bundle_evidence':{'body_sha256','bundle_digest','inventory_revision','skill_revision'},'skill_choice':{'bundle_digest','inventory_revision','skill_revision'},'identity':set()}.items():
    if k in event:
     need(type(event[k]) is dict and set(event[k])<=ks,'event nested schema')
     for z,v in event[k].items():need(type(v) is int and v>=0 if z=='byte_length' else isinstance(v,str) and SHA.fullmatch(v),'event nested value')
 source_by_path={x['path']:x['expected_sha256'] for x in inv}
 for x in ledger['entries']:
  if x['original'] in source_by_path:need(x['original_sha256']==source_by_path[x['original']],'source inventory join')
 for engine in ['codex','claude']:
  rt=[read(f.name) for f in P.glob(engine+'-runtime-*.json')];need(len(rt)==3,'runtime report count')
  for x in rt:
   need(x['electron_pid']==x['launch_electron_pid'],'launch electron')
   need(x['manifest_digest']==scope['actual_runtime_manifest_digest'],'runtime manifest')
   need(x['launch_artifact_hashes']=={k:scope['candidate'][k] for k in ['asar','host','sidecar','wheel']},'launch artifact hashes')
   need(set(x['origins'])=={'unchain_file','runtime_protocol_file','sqlite_v2_file'},'runtime origins')
  for phase in ['U','N']:
   z=read(engine+'-shutdown-'+phase+'.json');s=read(engine+'-v3-'+phase+'-settled-independent.projection.json')
   need(z['all_owned_gone'] is True and z['old_electron']==s['consumer_electron_pid'] and z['old_sidecar']==s['consumer_sidecar_pid'],'shutdown join')
  z=read(engine+'-teardown.json');need(z['all_owned_remaining_count']==0 and z['profile_removed_after_evidence'] is True,'teardown')
 incident=read('reopen-incident.json');need(incident['remaining_exact_identity_count']==0 and incident['default_profile_startup_effects']=='NOT_AUDITED' and incident['profile_contents_read_or_modified_by_cleanup'] is False,'incident scope')
 stale=read('stale-assessment.json');need(stale['old_skill_sha256']!=stale['replacement_skill_sha256'] and stale['old_canonical_events_preserved']==16 and [(x['seq'],x['kind']) for x in stale['added_canonical']]==[(17,'user.message'),(18,'openbox.run.failed')] and stale['physical_effects_still']==1 and stale['provider_fixture_wire_rows_still']==9 and stale['unchanged_file_hashes']['wire']==sh(P/'stale-codex-wire.jsonl') and stale['cleanup']['positive_archived_assessment_unchanged']==stale['positive_immutable_sha256'] and stale['cleanup']['status']=='OBSERVED_ORIGINAL_AND_NEGATIVE_PROCESSES_AND_FIXTURE_CLOSED','stale facts')
 for engine in ['codex','claude']:
  for prefix in ['v3','skill-v3']:
   u=read(engine+'-'+prefix+'-U-settled-independent.projection.json');n=read(engine+'-'+prefix+'-N-settled-independent.projection.json')
   need(u['generation']['generation']==1 and n['generation']['generation']==2 and u['generation']['run_id']!=n['generation']['run_id'] and u['generation']['identity_digest']==n['generation']['identity_digest'],'generation continuity')
   need(u['events']==n['events'][:len(u['events'])] and u['effect_sha256']==n['effect_sha256'] and u['physical_effects']==n['physical_effects']==1,'canonical prefix and effect')
   need(all(any(x['kind']==k for x in u['events']) for k in ['tool.approval','tool.decision','openbox.tool.call','openbox.tool.result']),'canonical receipts')
  a=read('skill-'+engine+'-assessment.json');wire=[json.loads(x,object_pairs_hook=unique) for x in (P/('skill-'+engine+'-wire.jsonl')).read_text().splitlines()]; projection=a['skill_digest_and_wire_projection'];req=[x for x in wire if x['event']=='request' and x['seq']==projection['resumed_seq']];need(len(req)==1 and req[0]['skill']['bundle_digest']==projection['bundle_digest'] and req[0]['skill']['skill_revision']==projection['skill_revision'] and req[0]['skill']['current_projection_sha256']==projection['projection_sha256'] and a['denied_on_N'] is True and a['original_run_id']!=a['new_run_id'],'Skill projection link')
 for e in ['codex','claude']:
  f=read(e+'-ack-fault.json');need(set(f['approval_chain'])=={'binding_sha256','claim_sha256','executor_call_sha256','fixture_provider_call_sha256','interaction_sha256','sidecar_initial_call_state','sidecar_later_same_call_poll_state','host_executor_update_accepted','original_rid_poll_state'},'ACK schema');need(all(SHA.fullmatch(f['approval_chain'][x]) for x in ['binding_sha256','claim_sha256','executor_call_sha256','fixture_provider_call_sha256','interaction_sha256']),'ACK digests');need((f['approval_chain']['sidecar_initial_call_state'],f['approval_chain']['sidecar_later_same_call_poll_state'],f['approval_chain']['host_executor_update_accepted'],f['approval_chain']['original_rid_poll_state'])==('running','waiting',True,'approval'),'ACK approval state');
  for g in [1,2]:
   a=read(e+'-ack-generation-'+str(g)+'.json');v=f['generations'][g-1];need(set(a)=={'generation','spawn_pid','consumer_pid','manifest','sidecar_sha256','origins'} and a['generation']==g and a['spawn_pid']==v['sidecar_bootloader_pid'] and a['consumer_pid']==v['sidecar_consumer_pid'] and a['sidecar_sha256']==scope['candidate']['sidecar'] and a['manifest']==scope['actual_runtime_manifest_digest'],'ACK consumer join');need({k:x['normalized'] for k,x in a['origins'].items()}=={'unchain':'<EXTRACTION_ROOT>/unchain/__init__.py','runtime_protocol':'<EXTRACTION_ROOT>/unchain/runtime/runtime_protocol.py','sqlite_v2':'<EXTRACTION_ROOT>/unchain/persistence/sqlite_v2.py'},'ACK origin')
  need(f['actual_acks_suppressed']==1 and f['main_stop_both_generations']=={'status':'unknown','cleanup':'unconfirmed','effects':'unknown'} and f['host_stop_both_generations']=={'status':'cancelled','cleanup':'confirmed','effects':'unknown'},'ACK stop outcome');need(f['restart_recovery']['main_poll_state']=='unknown' and f['restart_recovery']['no_prior_approval_returned'] is True and f['restart_recovery']['new_prepares_or_starts']==0,'ACK restart fence');need(f['wire']['after_stop_rows']==0 and f['wire']['after_restart_rows']==0 and f['wire']['unique_correlated_shell_proposals']==1,'ACK wire fence')
 for label in ['normal-codex','normal-claude','skill-codex-U','skill-codex-N','skill-claude-U','skill-claude-N','stale-codex']:
  w=read(label+'-consumer.json');m=read(w['manifest_file'])
  need(w['pid']==w['live_provenance']['pid'],'consumer origin PID '+label);need(set(w['live_provenance']['origins'])=={'unchain_file','runtime_protocol_file','sqlite_v2_file'},'consumer origin presence');need(w['health_runtime_protocol_ready'] is True and w['health_runtime_protocol_immutable'] is True and w['health_runtime_protocol_verification']=='runtime_protocol' and w['identity_before_after_match'] is True,'consumer health')
  need(w['actual_manifest_digest']==w['live_provenance']['manifest_digest']==m['manifest_digest']==scope['actual_runtime_manifest_digest'],'consumer manifest '+label)
  need(sh(P/w['manifest_file'])==w['manifest_file_sha256']=='69af5f6c8d9ff854cd26234f316ec90d4c2a555ad5fcdd2ad368afa54b257616','body SHA '+label)
  for origin,v in w['live_provenance']['origins'].items():
   need(set(v)=={'normalized','original_utf8_sha256'} and bool(SHA.fullmatch(v['original_utf8_sha256'])),'origin schema')
   need(v['normalized']=={'unchain_file':'<EXTRACTION_ROOT>/unchain/__init__.py','runtime_protocol_file':'<EXTRACTION_ROOT>/unchain/runtime/runtime_protocol.py','sqlite_v2_file':'<EXTRACTION_ROOT>/unchain/persistence/sqlite_v2.py'}[origin],'origin suffix')
 for e in ['codex','claude']:
  w=read('normal-'+e+'-consumer.json');rt=[read(x.name) for x in P.glob(e+'-runtime-*.json')];hits=[x for x in rt if x['sidecar_pid']==w['pid'] and x['electron_pid']==w['electron_pid']];need(len(hits)==1 and hits[0]['origins']==w['live_provenance']['origins'],'normal origin join')
 # Actual process joins apply only to snapshots that have independently retained reports.
 for e in ['codex','claude']:
  for phase in ['U','N']:
   snap=read(f'{e}-skill-v3-{phase}-settled-independent.projection.json');w=read(f'skill-{e}-{phase}-consumer.json')
   need(snap['consumer_sidecar_pid']==w['pid'] and snap['consumer_electron_pid']==w['electron_pid'],'Skill snapshot PID')
   normal=read(f'{e}-v3-{phase}-settled-independent.projection.json')
   candidates=[read(f.name) for f in P.glob(e+'-runtime-*.json')]
   hits=[r for r in candidates if r['runtime_report_sha256']==normal['runtime_report_sha256']]
   need(len(hits)==1 and hits[0]['sidecar_pid']==normal['consumer_sidecar_pid'] and hits[0]['electron_pid']==normal['consumer_electron_pid']==hits[0]['launch_electron_pid'],'ordinary runtime PID')
 counts={'normal-codex':9,'normal-claude':8,'skill-codex':9,'skill-claude':8,'stale-codex':9}
 allowed={'all_counts','auxiliary','body_sha256','call_sha256','catalog','engine','event','monotonic_ns','phase','request_seq','seq','skill','turn','typed_results','user_counts'}
 for case,count in counts.items():
  rows=[json.loads(s,object_pairs_hook=unique) for s in (P/(case+'-wire.jsonl')).read_text().splitlines()];need(len(rows)==count,'wire count');byseq={}
  for row in rows:
   need(set(row)<=allowed and {'event','seq','phase','engine'}<=set(row),'wire keys')
   required={'barrier':{'engine','event','monotonic_ns','phase','seq'},'request':{'all_counts','auxiliary','body_sha256','catalog','engine','event','monotonic_ns','phase','seq','turn','typed_results','user_counts'},'tool_proposal':{'call_sha256','engine','event','monotonic_ns','phase','request_seq','seq','turn'}};need(row.get('event') in required and set(row)==required[row['event']] | ({'skill'} if 'skill' in row else set()),'type required keys');
   need(row['event'] in {'barrier','request','tool_proposal'} and row['phase'] in {'initial','recovery'} and row['engine'] in {'codex','claude'},'wire enums')
   need(row['engine']==case.split('-')[-1] and (row.get('turn') in {'U','N',None}),'wire engine/turn')
   for k,v in row.items():
    if k in {'seq','request_seq','monotonic_ns'}:need(type(v) is int and v>=0,'integer')
    elif k in {'catalog','auxiliary'}:need(type(v) is bool,'boolean')
    elif k in {'body_sha256','call_sha256'}:need(isinstance(v,str) and SHA.fullmatch(v) is not None,'digest')
    elif k in {'all_counts','user_counts'}:need(type(v) is dict and set(v)<=({'F','N','T','U'} if k=='all_counts' else {'N','U'}) and all(type(z) is int and z>=0 for z in v.values()),'counter map')
    elif k=='typed_results':need(type(v) is list and all(isinstance(x,str) and SHA.fullmatch(x) for x in v),'typed results')
    elif k=='skill':
     need(type(v) is dict and set(v)=={'bundle_digest','current_projection_count','current_projection_sha256','historical_projection_count','skill_revision'},'skill schema')
     need(all(v[x] is None or (isinstance(v[x],str) and SHA.fullmatch(v[x])) for x in ['bundle_digest','current_projection_sha256','skill_revision']) and all(type(v[x]) is int and v[x]>=0 for x in ['current_projection_count','historical_projection_count']),'skill values')
   need(row['seq'] not in byseq,'duplicate wire seq')
   if row['event']=='tool_proposal':
    previous=byseq.get(row.get('request_seq'));need(previous is not None and previous['event']=='request' and previous['engine']==row['engine'] and previous['phase']==row['phase'] and previous.get('turn')==row.get('turn') and previous['seq']<row['seq'] and bool(SHA.fullmatch(row.get('call_sha256',''))),'proposal link')
   need(not byseq or row['seq']>max(byseq) and row['monotonic_ns']>=byseq[max(byseq)]['monotonic_ns'],'wire order');byseq[row['seq']]=row
  need(not any(r.get('turn')=='F' or r.get('all_counts',{}).get('F',0)!=0 for r in rows),'F request');barriers=[r for r in rows if r['event']=='barrier'];need(len(barriers)==1 and all(r['seq']>barriers[0]['seq'] for r in rows if r.get('turn')=='N'),'barrier ordering');
  if not case.startswith('stale-'):
   e=case.split('-')[-1];prefix=case.split('-')[0];raw=(P/(case+'-wire.jsonl')).read_bytes().splitlines(keepends=True);
   for phase,parts in [('U',raw[:4]),('N',raw)]:
    snap=read(e+'-'+('v3' if prefix=='normal' else 'skill-v3')+'-'+phase+'-settled-independent.projection.json');need(snap['wire_sha256']==hashlib.sha256(b''.join(parts)).hexdigest(),'snapshot wire join');need(snap['physical_effects']==1,'effect count');
    if 'structured_wire_skill' in snap:
     skill=snap['structured_wire_skill'];need(set(skill)=={'bundle_digest','current_projection_count','current_projection_sha256','historical_projection_count','skill_revision'} and all(type(skill[k]) is int and skill[k]>=0 for k in ['current_projection_count','historical_projection_count']) and all(skill[k] is None or isinstance(skill[k],str) and SHA.fullmatch(skill[k]) for k in ['bundle_digest','current_projection_sha256','skill_revision']),'snapshot skill schema')
 need((P/'skill-codex-wire.jsonl').read_bytes()==(P/'stale-codex-wire.jsonl').read_bytes(),'stale wire changed')
 for f in P.iterdir():
  if f.suffix in {'.json','.jsonl','.md'}:need(not re.search(r'/Users/|/home/|/private/|barrier_token|secretref|authorization',f.read_text(),re.I),'unapproved text '+f.name)
 print('PASS: fixed projection integrity, source inventory consistency, PID/manifest joins and synthetic wire schema/edges; no original or runtime execution verified')
LEDGER_SHA = '68d87049218286d5121464095e0b749545b87d11e3824495b1baa0e92072cf65'
SCOPE_SHA = '175e9adc51f920dcff429849dbe07d01152f53fb2c1835e8909059cc8b9caea0'
INVENTORY_SHA = 'adf95e5a2a5bc544f868e4d81c8779cd0d0f941a05b5cbba6a5508434560443a'
if __name__=='__main__':
 try:run()
 except (ValueError,KeyError,OSError,json.JSONDecodeError,TypeError) as e:print('FAIL:',e,file=sys.stderr);sys.exit(1)
