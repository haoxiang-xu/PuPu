const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), crypto=require('node:crypto');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {validateImage}=require('../../main/services/openbox/pdf');
const actualPlatform=process.platform;
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
let platform,arch,root;
beforeEach(()=>{platform=Object.getOwnPropertyDescriptor(process,'platform');arch=Object.getOwnPropertyDescriptor(process,'arch');Object.defineProperty(process,'platform',{value:'darwin',configurable:true});Object.defineProperty(process,'arch',{value:'arm64',configurable:true});root=fs.mkdtempSync(path.join(os.tmpdir(),'pdf-check-'));});
afterEach(()=>{Object.defineProperty(process,'platform',platform);Object.defineProperty(process,'arch',arch);jest.restoreAllMocks();fs.rmSync(root,{recursive:true,force:true});});
const child=()=>{const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.kill=jest.fn();process.nextTick(()=>{c.stdout.write(JSON.stringify({schema:'openbox.image.valid.v1',mime:'image/png',width:1,height:1}));c.emit('close',0);});return c;};

test('verifies and executes a private snapshot even if the source is replaced',async()=>{
 const binary=path.join(root,'helper'), original=Buffer.from('trusted helper'), attacker=Buffer.from('replacement');fs.writeFileSync(binary,original,{mode:0o700});
 const real=fs.openSync;let swapped=false;
 jest.spyOn(fs,'openSync').mockImplementation((p,...args)=>{const fd=real(p,...args);if(p===binary&&!swapped){swapped=true;fs.unlinkSync(binary);fs.writeFileSync(binary,attacker,{mode:0o700});}return fd;});
 let copy;const verify=jest.fn((_cmd,args)=>{copy=args[2];expect(copy).not.toBe(binary);expect(fs.readFileSync(copy)).toEqual(original);if(actualPlatform!=='win32'){expect(fs.statSync(copy).mode & 0o777).toBe(0o700);expect(fs.statSync(path.dirname(copy)).mode & 0o777).toBe(0o700);}return {status:0};});
 const spawn=jest.fn(p=>{expect(p).toBe(copy);expect(fs.readFileSync(p)).toEqual(original);return child();});
 await validateImage({binary,sha256:sha(original),data:Buffer.from('x'),tmpRoot:root,spawnProcess:spawn,verifyCode:verify},'image/png');
 expect(verify).toHaveBeenCalledTimes(1);expect(spawn).toHaveBeenCalledTimes(1);expect(fs.existsSync(copy)).toBe(false);
});

test.each(actualPlatform==='win32'?['oversize','digest']:['symlink','oversize','digest'])('rejects %s helper before signature or execution',async kind=>{
 const binary=path.join(root,'helper'), good=Buffer.from('trusted');
 if(kind==='symlink'){const target=path.join(root,'target');fs.writeFileSync(target,good,{mode:0o700});fs.symlinkSync(target,binary);}
 else {fs.writeFileSync(binary,good,{mode:0o700});if(kind==='oversize')fs.truncateSync(binary,64*1024*1024+1);}
 const verify=jest.fn(()=>({status:0})),spawn=jest.fn();
 await expect(validateImage({binary,sha256:sha(kind==='digest'?Buffer.from('other'):good),data:Buffer.from('x'),tmpRoot:root,spawnProcess:spawn,verifyCode:verify},'image/png')).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
 expect(verify).not.toHaveBeenCalled();expect(spawn).not.toHaveBeenCalled();expect(fs.readdirSync(root).filter(x=>x.startsWith('openbox-pdf-'))).toEqual([]);
});

test('cleans the private copy when code signature verification fails',async()=>{
 const binary=path.join(root,'helper'),good=Buffer.from('trusted');fs.writeFileSync(binary,good,{mode:0o700});const spawn=jest.fn();
 await expect(validateImage({binary,sha256:sha(good),data:Buffer.from('x'),tmpRoot:root,spawnProcess:spawn,verifyCode:()=>({status:1})},'image/png')).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
 expect(spawn).not.toHaveBeenCalled();expect(fs.readdirSync(root).filter(x=>x.startsWith('openbox-pdf-'))).toEqual([]);
});

test('helper uses nonblocking open and rejects a nonregular descriptor',async()=>{
 const binary=path.join(root,'helper'),good=Buffer.from('trusted');fs.writeFileSync(binary,good,{mode:0o700});
 const open=jest.spyOn(fs,'openSync'),real=fs.fstatSync;
 jest.spyOn(fs,'fstatSync').mockImplementation(fd=>{const st=real(fd);return new Proxy(st,{get(target,prop){return prop==='isFile'?()=>false:Reflect.get(target,prop);}});});
 const verify=jest.fn(),spawn=jest.fn();
 await expect(validateImage({binary,sha256:sha(good),data:Buffer.from('x'),tmpRoot:root,spawnProcess:spawn,verifyCode:verify},'image/png')).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
 const flags=open.mock.calls.find(([p])=>p===binary)[1];
 if(fs.constants.O_NONBLOCK)expect(flags & fs.constants.O_NONBLOCK).toBe(fs.constants.O_NONBLOCK);
 expect(verify).not.toHaveBeenCalled();expect(spawn).not.toHaveBeenCalled();
});
