// Trusted, read-only file verification. No Electron/renderer or CAD execution.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const fail=detail=>Object.assign(Error('Die integrierte CAD-Laufzeit fehlt oder ist beschädigt. Formnaro vollständig neu entpacken; das Modell bleibt erhalten. ('+detail+')'),{code:'FREECAD_RUNTIME_INVALID'});
async function verifyFiles(root,manifest,{signal}={}){
 const seen=new Set();let bytes=0;
 // Windows/older manifests use case-insensitive paths. The Linux AppImage ships
 // legitimate case-distinct terminfo entries, so its manifest stays exact.
 const pathKey=manifest.platform==='linux'?(file=>file):(file=>file.toLowerCase());
 for(const row of manifest.files){
  signal?.throwIfAborted();
  const link=row.link;
  const resolvedLink=typeof link==='string'&&!link.startsWith('/')&&!link.includes('\\')&&!link.includes('\0')?path.resolve(root,path.dirname(row.file),link):null;
  const insideRoot=resolvedLink!==null&&(resolvedLink===path.resolve(root)||resolvedLink.startsWith(path.resolve(root)+path.sep));
  const validLink=link===undefined||typeof link==='string'&&link.length>0&&!link.startsWith('/')&&!link.includes('\\')&&!link.includes('\0')&&insideRoot;
  if(typeof row.file!=='string'||row.file.includes('\\')||row.file.startsWith('/')||row.file.split('/').some(p=>!p||p==='.'||p==='..'||p.includes(':'))||seen.has(pathKey(row.file))||!validLink||link===undefined&&(!Number.isSafeInteger(row.size)||row.size<0||!/^[a-f0-9]{64}$/.test(row.sha256)))throw fail('Manifesteintrag');
  seen.add(pathKey(row.file));
 }
 let cursor=0,firstError;
 await Promise.all(Array.from({length:8},async()=>{
  while(cursor<manifest.files.length&&!firstError){
   const row=manifest.files[cursor++],file=path.join(root,row.file);
   try{
    if(row.link!==undefined){
     const stat=await fs.promises.lstat(file);if(!stat.isSymbolicLink()||await fs.promises.readlink(file)!==row.link)throw fail(row.file);
     continue;
    }
    const stat=await fs.promises.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==row.size)throw fail(row.file);
    const hash=createHash('sha256');for await(const chunk of fs.createReadStream(file)){signal?.throwIfAborted();hash.update(chunk);}
    if(hash.digest('hex')!==row.sha256)throw fail(row.file);bytes+=row.size;
   }catch(e){firstError??=signal?.aborted?e:fail(row.file);}
  }
 }));
 if(firstError)throw firstError;
 return {ok:true,version:manifest.version,files:seen.size,bytes,scope:manifest.scope??'complete',totalFiles:manifest.totalFiles??manifest.files.length};
}
module.exports={verifyFiles};
if(process.argv[2]==='formnaro-integrity'){
 const chunks=[];let size=0;process.stdin.on('data',chunk=>{size+=chunk.length;if(size>16*1024*1024)process.exit(125);chunks.push(chunk);});
 process.stdin.on('end',async()=>{let reply;try{const manifest=JSON.parse(Buffer.concat(chunks).toString('utf8'));reply={ok:true,value:await verifyFiles(process.argv[3],manifest)};}catch(error){reply={ok:false,error:error.message,code:error.code??'FREECAD_RUNTIME_INVALID'};}process.stdout.write(JSON.stringify(reply));});
}
