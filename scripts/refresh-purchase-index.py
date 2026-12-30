"""Refresh the compact, offline search index. No third-party CAD assets are bundled."""
import argparse
import base64
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import time
import urllib.request
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'backend' / 'purchase-index.json'
MOTORS = ['u7623','u8523','u13025']
def fetch(url, limit=14000000):
    req = urllib.request.Request(url,headers={'User-Agent':'Formnaro/0.166 CAD catalog'})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req,timeout=30) as reply:
                data=reply.read(limit+1)
                if len(data)>limit: raise ValueError(url)
                return data
        except OSError:
            if attempt==2: raise
            time.sleep(2+attempt)

def compact(obj):
    return json.dumps(obj,ensure_ascii=False,separators=(',',':')).encode()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache',type=Path,help='Reuse locally retrieved public API pages')
    args=parser.parse_args()
    def cached(key,url):
        file=args.cache/key if args.cache else None
        if file and file.is_file():return file.read_bytes()
        data=fetch(url)
        if file:
            file.parent.mkdir(parents=True,exist_ok=True)
            file.write_bytes(data)
        return data

    rows=[]
    page=1
    name=lambda prefix,k:prefix+'-'+hashlib.sha256(k.encode()).hexdigest()[:16]
    while True:
        doc=json.loads(cached('p%d.json'%page,'https://api.step.parts/v1/parts?pageSize=500&page='+str(page)))
        if page==1:
            catalog=doc['catalog']
            revision=doc['items'][0]['stepUrl'].split('/')[6]
            assert re.fullmatch('[a-f0-9]{40}',revision)
        if doc['page']!=page or doc['catalog']!=catalog:raise ValueError('Snapshot changed')
        for entry in doc['items']:
            k=entry['id']
            if not re.fullmatch('[a-zA-Z0-9_-]+',k) or entry['stepUrl']!=f'https://media.githubusercontent.com/media/earthtojake/step.parts/{revision}/catalog/step/{k}.step':raise ValueError(k)
            a=entry.get('attributes',{})
            dims=[a.get(v) for v in ['outerDiameterMm','lengthMm','boreMm']]
            if not dims[0]:dims[0]=a.get('diameterMm')
            rows.append([name('sp',k),k,entry['name'],entry['category'],entry['family'],a.get('manufacturer'),entry['byteSize'],entry['sha256'],*dims])
        if not doc['hasNextPage']:break
        page+=1
    assert len(rows)==catalog['partCount']
    tree=json.loads(cached('tree.json','https://api.github.com/repos/FreeCAD/FreeCAD-library/git/trees/master?recursive=1'))
    assert not tree['truncated'] and re.fullmatch('[a-f0-9]{40}',tree['sha'])
    for e in tree['tree']:
        k=e['path']
        if e['type']!='blob' or not k.lower().endswith(('.stp','.step')):continue
        assert '..' not in k.split('/')
        rows.append([name('fc',k),k,Path(k).stem,'freecad',k.split('/')[1],None,e['size'],e['sha']])
    if len(set(r[0] for r in rows))!=len(rows): raise ValueError('Duplicate IDs')
    motors={}
    for m in MOTORS:
        url='https://www.mosrac.com/uploads/pdf/mosrac-'+m+'-motor-catalog.zip'
        data=cached(m+'.zip',url)
        with ZipFile(io.BytesIO(data)) as archive:
            entry,=[f for f in archive.namelist() if f.lower().endswith(('.stp','.step'))]
            if archive.getinfo(entry).file_size>10000000:raise ValueError(entry)
            step=archive.read(entry)
        assert b'ISO-10303-21;' in step[:80]
        motors[m]={'id':'mosrac-'+m,'url':url,'size':len(data),'entry':entry,'archiveSHA256':hashlib.sha256(data).hexdigest(),'stepSHA256':hashlib.sha256(step).hexdigest()}
    payload={'step':revision,'freecad':tree['sha'],'motors':motors,'data':base64.b64encode(gzip.compress(compact(rows),mtime=0)).decode()}
    notice=cached('step-license.txt','https://raw.githubusercontent.com/earthtojake/step.parts/'+revision+'/LICENSE').decode()
    assert 'MIT License' in notice and 'earthtojake' in notice
    credit='STEP.parts · https://github.com/earthtojake/step.parts\n'+notice+'\nThird-party models retain their respective licenses.\nhttps://github.com/earthtojake/step.parts/blob/'+revision+'/THIRD_PARTY_NOTICES.md\n\nFreeCAD Library · https://github.com/FreeCAD/FreeCAD-library/tree/'+tree['sha']+'\nCC BY 3.0 · https://creativecommons.org/licenses/by/3.0/\nAttribution to the respective authors of each part is required.\nOnly the search metadata is included. Models are retrieved on demand.\n'
    (ROOT/'licenses'/'Formnaro-purchase-catalog.txt').write_text(credit,encoding='utf-8')
    OUT.write_bytes(compact(payload)+b'\n')
    print(len(rows),OUT.stat().st_size)
if __name__=='__main__':main()
