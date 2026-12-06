const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
// The macOS package ships the example projects as read-only resources. Seed the
// per-user project folder once; authored projects are never replaced.
function seedExamples({source,target,directory=path.dirname(target)}={}){
 if(!source||!target||!fs.existsSync(source))return {seeded:false,reason:'missing-source'};
 if(fs.existsSync(target))return {seeded:false,reason:'existing-target'};
 fs.mkdirSync(directory,{recursive:true});
 const stage=path.join(directory,'.formnaro-examples-'+crypto.randomUUID());
 try{
  fs.cpSync(source,stage,{recursive:true});
  fs.renameSync(stage,target);
  return {seeded:true,target};
 }catch(error){
  if(error.code==='EEXIST'||error.code==='ENOTEMPTY')return {seeded:false,reason:'existing-target'};
  throw error;
 }finally{fs.rmSync(stage,{recursive:true,force:true});}
}
module.exports={seedExamples};
