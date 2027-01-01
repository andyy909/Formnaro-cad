const {parentPort,workerData}=require('node:worker_threads');
// A revision check alone leaves a gap between the last stat and rename.
// Windows releases a named pipe on process death, even before JS cleanup.
// Never replace an existing writer's lock or fall back to an unlocked save.
async function save(job,signal){
 if(process.platform!=='win32'||!['ocad','fnpack'].includes(job.kind))return commit(job,signal);
 const path=require('node:path');
 const fs=require('node:fs/promises');
 const file=job.kind==='fnpack'?job.file:path.join(job.directory,require('./program-data.json')[job.args.key].file);
 const parent=await fs.realpath(path.dirname(file));
 const name=path.join(parent,path.basename(file)).toLowerCase();
 const id=require('node:crypto').createHash('sha256').update(name).digest('hex');
 const server=require('node:net').createServer(socket=>socket.destroy());
 await new Promise((resolve,reject)=>{
  server.once('error',error=>{
   if(!['EADDRINUSE','EACCES','EPERM','EBUSY'].includes(error.code))return reject(error);
   reject(Object.assign(Error('Für diese Datei läuft bereits eine automatische Sicherung in einer anderen Instanz.'),{code:'RECOVERY_CHANGED'}));
  });
  server.listen({path:'\\\\.\\pipe\\formnaro-recovery-'+id,exclusive:true},resolve);
 });
 try{return await commit(job,signal);}
 finally{await new Promise(resolve=>server.close(resolve));}
}
async function commit({kind,directory,args,file,sources,expected,legacyAIFile,cadOnly},signal){
 if(kind==='initialize')return require('./program-storage.cjs').createProgramStore(directory,{legacyAIFile,cadOnly}).initialize(args);
 if(kind==='ocad')return require('./program-storage.cjs').commitProgramChange(directory,args);
 if(kind!=='fnpack')throw Error('Ungültiger Sicherungsauftrag.');
 const fs=require('node:fs/promises');
 const {randomUUID}=require('node:crypto');
 const {openFnpack,writeFnpack,combineFnpackSources,fnpackPathStamp,publishRecovery}=require('./fnpack.cjs');
 const readers=[];
 const indexedSources=sources.map(source=>{
  let reader;
  async function verifiedReader(){
   if(!reader){
    const candidate=await openFnpack(source.file);
    readers.push(candidate);
    if(candidate.identity.indexSha256!==source.identity.indexSha256||candidate.identity.bytes!==source.identity.bytes)throw Error('Geometriepaket wurde inzwischen geändert.');
    reader=candidate;
   }
   return reader;
  }
  return {
   index:{blocks:source.blocks},
   copy:async(...params)=>(await verifiedReader()).copy(...params),
   copyRun:async(...params)=>(await verifiedReader()).copyRun(...params),
  };
 });
 let backedUp=false;
 async function shouldCommit(){
  if(await fnpackPathStamp(file)!==expected)return false;
  if(expected!=='missing'&&!backedUp){
   const temporary=file+'.vorher.'+randomUUID()+'.tmp';
   try{
    await fs.copyFile(file,temporary,require('node:fs').constants.COPYFILE_EXCL);
    const handle=await fs.open(temporary,'r+');
    try{await handle.sync();}finally{await handle.close();}
    if(await fnpackPathStamp(file)!==expected)return false;
    await fs.rename(temporary,file+'.vorher');
    backedUp=true;
   }finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
  }
  return await fnpackPathStamp(file)===expected;
 }
 try{
  let stamp;
  const rename=async(temp,dest)=>{stamp=await publishRecovery(temp,dest);};
  await writeFnpack(file,{...args,signal,shouldCommit,rename,source:combineFnpackSources(indexedSources)});
  return {stamp};
 }finally{await Promise.all(readers.map(reader=>reader.close()));}
}
async function run(job,signal,port){
 try{port.postMessage({ok:true,value:await save(job,signal)});}
 catch(error){port.postMessage({ok:false,error:error.message,code:error.code});}
}
if(parentPort){
 const cancelled=workerData.cancelled;
 void run(workerData,cancelled?{get aborted(){return Atomics.load(cancelled,0)!==0;}}:undefined,parentPort);
}else{
 const port=process.parentPort,controller=new AbortController();
 let started=false;
 port.on('message',({data})=>{
  if(data.cancel){controller.abort();return;}
  if(started)return;
  started=true;
  void run(data.job,controller.signal,port);
 });
 port.postMessage({ready:true});
}
