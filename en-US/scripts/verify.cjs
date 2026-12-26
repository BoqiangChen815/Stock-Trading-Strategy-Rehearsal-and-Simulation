'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
const allowed=[
 'TradingSys-Lab10.exe','README.md','docs/ACCEPTANCE.md','docs/FEED.md','docs/FILLS.md',
 'data/synthetic-replay.json','feed/read_quotes.py','scripts/build.ps1','scripts/verify.cjs',
 ...['Kit.cs','Main.cs','Lab.cs','Lab10.ico'].map(f=>'ui/'+f),
 ...['quotes','broker','lab','sources','bridge'].map(f=>`src/${f}.cjs`),
 ...['engine','chase','strategy','us-session','extended','policy','original/breakout-one','original/buy-one','original/lower-low','original/stop-one','original/trailing-close','original/trailing-stop'].map(f=>`lib/${f}.cjs`),
 'tests/lab.test.cjs','tests/broker.test.cjs','tests/test_feed.py'
].sort();
function scan(){return allowed.map(file=>{const p=path.resolve(root,file);assert.ok(fs.lstatSync(p).isFile());const bytes=fs.readFileSync(p);return {path:file,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};});}
function verify(){const manifest=JSON.parse(fs.readFileSync(path.join(root,'RELEASE-MANIFEST.json'),'utf8'));assert.equal(manifest.version,'2.0.0-preview.10');assert.equal(manifest.environment,'LOCAL_ONLY');assert.deepEqual(manifest.files,scan());console.log(`PASS ${allowed.length} payloads: Preview.10 local-only lab, SHA-256 verified.`);}
if(require.main===module)verify();module.exports={scan,verify};
