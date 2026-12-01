const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const crypto=require('node:crypto'),os=require('node:os');
test('two watch downloads support Zepp probes and byte-exact resumed transfers',async t=>{
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'watch-range-'));
  t.after(()=>fs.rmSync(scratch,{recursive:true,force:true}));
  fs.mkdirSync(path.join(scratch,'node_modules'));
  // Use the installed QR dependency while isolating all fixtures from real releases.
  fs.symlinkSync(path.dirname(require.resolve('qrcode/package.json')),path.join(scratch,'node_modules','qrcode'),'junction');
  fs.copyFileSync(path.join(__dirname,'server.cjs'),path.join(scratch,'server.cjs'));
  const keys={}, manifest={}, local=scratch;
  for(const [model,name] of [['bip6','Bip-6'],['bipmax','Bip-Max']]){
    const key=crypto.randomBytes(32),iv=crypto.randomBytes(12),content=crypto.randomBytes(2048);
    const enc=crypto.createCipheriv('aes-256-gcm',key,iv);enc.setAAD(Buffer.from(model));
    const encrypted=Buffer.concat([enc.update(content),enc.final()]);
    keys[model]=key.toString('base64url');manifest[model]={keyHash:crypto.createHash('sha256').update(key).digest('hex')};
    fs.writeFileSync(path.join(scratch,model+'.enc'),Buffer.concat([iv,enc.getAuthTag(),encrypted]));
    fs.writeFileSync(path.join(scratch,'NES-Corner-'+name+'.zpk'),content);
  }
  fs.writeFileSync(path.join(scratch,'manifest.json'),JSON.stringify(manifest));
  const server=require(path.join(scratch,'server.cjs'));
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok)); t.after(()=>server.close());
  const host='http://127.0.0.1:'+server.address().port;
  for (const [model,name] of [['bip6','Bip-6'],['bipmax','Bip-Max']]) {
    const url=host+'/i/'+model+'/'+keys[model]+'/face-0.1.1.zpk?test=1';
    assert.equal((await fetch(url.replace('face-0.1.1.zpk','face.zpk'),{method:'HEAD'})).status,200);
    const data=fs.readFileSync(path.join(local,'NES-Corner-'+name+'.zpk'));
    const head=await fetch(url,{method:'HEAD'});assert.equal(head.status,200);
    assert.equal(head.headers.get('content-type'),'application/octet-stream');
    assert.equal(Number(head.headers.get('content-length')),data.length);
    assert.equal(head.headers.get('accept-ranges'),'bytes'); assert.equal((await head.arrayBuffer()).byteLength,0);
    const parts=[];
    for(const [range,from,to] of [['0-31',0,31],['32-',32,data.length-1],['-16',data.length-16,data.length-1]]){
      const res=await fetch(url,{headers:{Range:'bytes='+range}});
      assert.equal(res.status,206);assert.equal(res.headers.get('content-range'),'bytes '+from+'-'+to+'/'+data.length);
      const segment=Buffer.from(await res.arrayBuffer());assert.deepEqual(segment,data.subarray(from,to+1));
      if(range!=='-16')parts.push(segment);
    }
    assert.deepEqual(Buffer.concat(parts),data);
    const out=await fetch(url,{headers:{Range:'bytes='+data.length+'-'}});assert.equal(out.status,416);
    assert.equal(out.headers.get('content-range'),'bytes */'+data.length);
    const full=await fetch(url,{headers:{Range:'bytes=0-31','If-Range':'"old"'}});assert.equal(full.status,200);
    assert.deepEqual(Buffer.from(await full.arrayBuffer()),data);
    const wrong=await fetch(url.replace(keys[model],keys[model==='bip6'?'bipmax':'bip6']),{headers:{Range:'bytes=0-31'}});
    assert.equal(wrong.status,404);
  }
});
