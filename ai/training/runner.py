"""Offline-LoRA für das Formnaro-Labor. Start nur über den lokalen Laborprozess."""
import json, math, os, random, sys, time
from pathlib import Path
from contextlib import nullcontext
from types import SimpleNamespace
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from examples import training
# Keep Qwen on packaged PyTorch operations even when Transformers detects CUDA.
os.environ.update(HF_HUB_OFFLINE="1",TRANSFORMERS_OFFLINE="1",USE_HUB_KERNELS="0",TOKENIZERS_PARALLELISM="false")
sys.stdout.reconfigure(encoding="utf8")
def emit(**event):
    print(json.dumps(event,ensure_ascii=True,allow_nan=False),flush=True)
def check():
    if (run/"stop").exists() or not run.exists():
        raise SystemExit(2)
def save(name,value):
    (run/name).write_text(json.dumps(value,ensure_ascii=False),encoding="utf8")
def read(file):
    return json.loads(file.read_text(encoding="utf8"))
run=Path(sys.argv[1])
base=Path(sys.argv[2])
def adapter_path(root,key):
    # Bundled adapters take precedence over a user file with the same ID.
    if os.environ.get("FORMNARO_AI_MODULES"):
        folder=Path(os.environ["FORMNARO_AI_MODULES"])/key
        if folder.is_dir():
            return folder
    return root/key

if os.getenv("FORMNARO_AI_MODULES"):
    from release_guard import check_release, check_adapter
    check_release(base, Path(os.environ["FORMNARO_AI_MODULES"]), HERE.parents[2 if HERE.name == "training" else 0] / "release-files.json")

resident_mode=sys.argv[3:]==["--resident"]
if resident_mode:
    import resident
else:
    args=SimpleNamespace(**read(run/"plan.json"))
    parent=None if args.parent=="base" else adapter_path(run.parent,args.parent)
    emit(phase="load",done=0)
cuda_root = os.getenv("FORMNARO_AI_CUDA_ROOT")
if cuda_root:
    sys.path.insert(0, cuda_root)
try:
    import torch
except (ImportError, OSError, RuntimeError):
    if cuda_root:
        raise SystemExit(78)
    raise
from transformers import AutoModelForCausalLM,AutoTokenizer
from peft import LoraConfig,PeftModel,get_peft_model
from hardware import choose_device, cuda_failure
REQUESTED=os.getenv("FORMNARO_AI_DEVICE","auto")
DEVICE,BATCH=choose_device(torch,REQUESTED,not resident_mode)
if DEVICE=="cpu":
    torch.set_num_threads(min(4, os.cpu_count() or 1))
if not resident_mode:
    # Keep the planned number of optimizer updates when switching devices.
    args.batch=min(args.batch,BATCH)
CUDA=DEVICE=="cuda"
DTYPE=torch.bfloat16 if CUDA else torch.float32
def device_name():
    return torch.cuda.get_device_name() if CUDA else "CPU"
def peak_mib():
    return torch.cuda.max_memory_allocated()/2**20 if CUDA else 0
SYSTEM="Formnaro. Antworte nur mit einem JSON-Befehl oder null."
def prompt(tok,text):
    return tok.apply_chat_template([dict(role="system",content=SYSTEM),dict(role="user",content=text)],
        tokenize=True,return_dict=False,add_generation_prompt=True,enable_thinking=False)

def batchpad(seqs,pad,left=False):
    width=max(map(len,seqs))
    out=[([pad]*(width-len(s))+s if left else s+[pad]*(width-len(s))) for s in seqs]
    return torch.tensor(out,device=DEVICE,dtype=torch.long)


def train(model,tok,rows,resume=None):
    if resume is None:
        resume=parent is not None
    examples=[]
    for i,(text,cmd) in enumerate(rows):
        if i%100==0:
            check()
            emit(phase="encode",done=i,total=len(rows))
        a=prompt(tok,text)
        if len(a)>180: raise ValueError("Eine Eingabe ist zu lang. Bitte kürzer formulieren.")
        b=tok.encode(json.dumps(cmd,separators=(',',':')),add_special_tokens=False)+[tok.eos_token_id]
        examples.append((a+b,[-100]*len(a)+b,text))
    config=LoraConfig(r=16,lora_alpha=32,target_modules=['q_proj','k_proj','v_proj','o_proj'],
                      lora_dropout=0,bias='none',task_type='CAUSAL_LM')

    net=model if resume else get_peft_model(model,config)
    lr=0.00010 if resume else 0.00025
    if CUDA: torch.cuda.reset_peak_memory_stats()
    net.train()
    params=[p for p in net.parameters() if p.requires_grad]
    opt=torch.optim.AdamW(params,lr=lr,fused=CUDA)
    total=args.epochs*math.ceil(len(rows)/args.batch)
    start=time.perf_counter()
    steps=tokens=0
    losses=[]
    seen=0
    for epoch in range(args.epochs):
        random.shuffle(examples)
        for i in range(0,len(examples),args.batch):
            check()
            part=examples[i:i+args.batch]
            seq,labels,texts=zip(*part)
            x=batchpad(seq,tok.pad_token_id)
            y=batchpad(labels,-100)
            tokens+=sum(map(len,seq))
            factor=min((steps+1)/10,0.2+0.8*(1+math.cos(math.pi*steps/total))/2)
            opt.param_groups[0]['lr']=lr*factor
            opt.zero_grad(set_to_none=True)
            with torch.autocast('cuda',dtype=torch.bfloat16) if CUDA else nullcontext():
                hidden=net.get_base_model().model(input_ids=x,attention_mask=x.ne(tok.pad_token_id),use_cache=False).last_hidden_state
                target=y[:,1:]
                mask=target.ne(-100)
                logits=net.get_output_embeddings()(hidden[:,:-1][mask])
                loss=torch.nn.functional.cross_entropy(logits.float(),target[mask])
            loss.backward()
            torch.nn.utils.clip_grad_norm_(params,1.0,error_if_nonfinite=True)
            opt.step()
            losses.append(loss.item())
            steps+=1

            seen+=len(part)
            if steps==1 or steps%5==0 or steps==total:
                emit(phase="train",done=seen,total=len(rows)*args.epochs,epoch=epoch+1,steps=steps,
                     loss=sum(losses[-10:])/len(losses[-10:]),seconds=time.perf_counter()-start,
                     peakMiB=peak_mib(),latest=texts[-1])
    if CUDA: torch.cuda.synchronize()
    stats=dict(seconds=time.perf_counter()-start,examples=len(rows),epochs=args.epochs,steps=steps,
        batch=args.batch,tokens=tokens,trainable=sum(p.numel() for p in params),peakMiB=peak_mib(),
        gpu=device_name(),loss=losses)

    stats.update(lr=lr,unique=len(set(t for t,_ in rows)),seen=seen)
    net.save_pretrained(run,safe_serialization=True,save_embedding_layers=False)
    save("stats.json",stats)
    emit(phase="saved",done=seen,stats={k:v for k,v in stats.items() if k!="loss"})
    return net

@torch.inference_mode()
def generate(net,tok,texts):
    x=batchpad([prompt(tok,t) for t in texts],tok.pad_token_id,True)
    result=net.generate(input_ids=x,attention_mask=x.ne(tok.pad_token_id).long(),max_new_tokens=46,
        do_sample=False,top_p=None,top_k=None,temperature=None,pad_token_id=tok.pad_token_id,
        eos_token_id=tok.eos_token_id)
    return tok.batch_decode(result[:,x.size(1):],skip_special_tokens=True)

def parse(raw):
    try:
        c=json.loads(raw)
        if c is None: return True,None
        if not isinstance(c,dict) or set(c)!={'op','type','size'} or c['op']!='create':return False,None
        s=c['size']
        if not isinstance(s,list) or len(s)!=3 or not all(type(v)==int and 0<v<=1000 for v in s):return False,None
        if c['type']=='box' or (c['type']=='cylinder' and s[0]==s[1]) or (c['type']=='sphere' and len(set(s))==1):
            return True,c
    except (ValueError,TypeError):
        pass
    return False,None


def evaluate(net,tok,cases,phase,probes=()):
    fixed=len(cases)
    cases=cases+[(t,c) for t,c,_ in probes]
    net.eval()
    start=time.perf_counter()
    results=[]
    for i in range(0,len(cases),8):
        check()
        batch=cases[i:i+8]
        for (text,expected),raw in zip(batch,generate(net,tok,[p[0] for p in batch])):
            valid,c=parse(raw)
            results.append(dict(text=text,expected=expected,raw=raw,valid=valid,command=c,ok=valid and c==expected))
        emit(phase=phase,done=len(results),total=len(cases),correct=sum(r["ok"] for r in results),
             seconds=time.perf_counter()-start,latest=results[-1]["text"],lastOk=results[-1]["ok"])
    save(phase+".json",results[:fixed])
    if probes:
        extra=results[fixed:]
        for row,(_,_,category) in zip(extra,probes,strict=True):
            row["category"]=category
        save("fresh-"+phase+".json",extra)
    return sum(r["ok"] for r in results[:fixed])

def main():
    emit(phase="device",gpu=device_name(),batch=args.batch)
    random.seed(args.seed)
    torch.manual_seed(args.seed)
    cases=read(HERE/"core.json")
    for label,a,ca,b,cb in read(HERE/"pairs.json"):
        cases.extend([(a,ca),(b,cb)])
    check()
    tok=AutoTokenizer.from_pretrained(base,local_files_only=True)
    if getattr(args,"stack",None):
        from module_runner import execute
        return execute(sys.modules[__name__],tok,cases)
    net=AutoModelForCausalLM.from_pretrained(base,local_files_only=True,dtype=DTYPE,use_safetensors=True).to(DEVICE)
    if parent:
        if os.getenv("FORMNARO_AI_MODULES"):
            check_adapter(parent)
        net=PeftModel.from_pretrained(net,parent,local_files_only=True,is_trainable=args.mode=="train")
    check()
    emit(phase="loaded",gpu=device_name(),freeMiB=torch.cuda.mem_get_info()[0]//2**20 if CUDA else None)
    if args.mode=="ask":
        net.eval()
        emit(phase="answer",answer=generate(net,tok,[args.text])[0])
        return
    probes=[]
    if args.mode=="train":
        if getattr(args,"adaptive",False):
            from adaptive import prepare,focus
            history=[]
            if parent:
                for file in ("after.json","fresh-after.json"):
                    if (parent/file).is_file():
                        history.extend(read(parent/file))
            weights=focus(history)
            past=[(row["text"],row["expected"]) for row in history]
            rows,probes,mix=prepare(args.count,args.seed,cases,args.own,weights,past)
        else:
            rows=training(args.count,args.seed,cases+args.own)
        rows+=args.own*args.repeat
        assert not {t.casefold() for t,_ in cases}&{t.casefold() for t,_ in rows}
        save("examples.json",rows)
        if getattr(args,"quick",False):
            cases=[cases[i] for i in (0,16,28,36)]
        before=evaluate(net,tok,cases,"before",probes)
        net=train(net,tok,rows)
        check()
        # Prüfe die gespeicherten Gewichte, nicht nur den Trainingszustand.
        del net
        import gc
        gc.collect()
        if CUDA: torch.cuda.empty_cache()
        net=AutoModelForCausalLM.from_pretrained(base,local_files_only=True,dtype=DTYPE,use_safetensors=True).to(DEVICE)
        net=PeftModel.from_pretrained(net,run,local_files_only=True)
        emit(before=before)
    evaluate(net,tok,cases,"after",probes)
    if probes:
        errors=focus(read(run/"after.json")+read(run/"fresh-after.json"))
        save("adaptive.json",dict(focus=weights,mix=mix,next=errors))

if __name__=="__main__":
    if resident_mode:
        resident.serve(sys.modules[__name__],resident.connect())
    else:
        try:
            main()
        except RuntimeError as exc:
            if CUDA and REQUESTED=="auto" and cuda_failure(exc):
                # Exit first so Windows releases the full CUDA context before retry.
                raise SystemExit(78) from exc
            raise
