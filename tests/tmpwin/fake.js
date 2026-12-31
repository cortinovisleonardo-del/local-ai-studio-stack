// UI + scripted model on 8080
const http=require('http'),fs=require('fs'),path=require('path');const web=process.argv[2];
const T={'.js':'text/javascript','.css':'text/css','.html':'text/html'};
const script=[['read',{path:'a.txt'}],['plan',{steps:[{goal:'Change line 5',file:'a.txt'},{goal:'Add b',file:'b.txt',new:true}]}],
 ['edit',{path:'a.txt',edits:[{oldText:'line 5\n',newText:'agent 5\n'}]}],['step_done',{}],['write',{path:'b.txt',content:'agent b\n'}],['step_done',{}]];
http.createServer(async(q,r)=>{const u=q.url.split('?')[0];
 if(u==='/v1/models'||u==='/models'){r.setHeader('content-type','application/json');return r.end(JSON.stringify({data:[{id:'fake',object:'model',status:{value:'loaded',args:['--ctx-size','49152']},meta:{n_ctx:49152}}]}))}
 if(u==='/props'){r.setHeader('content-type','application/json');return r.end(JSON.stringify({default_generation_settings:{n_ctx:49152},total_slots:1}))}
 if(u==='/v1/chat/completions'){let b='';for await(const c of q)b+=c;b=JSON.parse(b);const m=b.messages;const lastU=m.map(x=>x.role).lastIndexOf('user');const n=m.length-1-lastU?m.slice(lastU).filter(x=>x.role==='tool').length:0;
  const txt=JSON.stringify(m[lastU].content);const again=/again please/.test(txt);
  r.setHeader('content-type','text/event-stream');const s=d=>r.write('data: '+JSON.stringify({id:'x',object:'chat.completion.chunk',choices:[{index:0,delta:d,finish_reason:null}]})+'\n\n');
  const st=again?[]:script;
  if(st[n]){s({role:'assistant',tool_calls:[{index:0,id:'c'+Date.now(),type:'function',function:{name:st[n][0],arguments:JSON.stringify(st[n][1])}}]});r.write('data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n')}
  else{s({role:'assistant',content:again?'TOLD:'+/put these files back[^"]*b\.txt/.test(txt):'All done.'});r.write('data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n')}
  return r.end('data: [DONE]\n\n')}
 const f=path.join(web,u==='/'?'index.html':u);if(fs.existsSync(f)&&fs.statSync(f).isFile()){r.setHeader('content-type',T[path.extname(f)]||'application/octet-stream');return fs.createReadStream(f).pipe(r)}
 r.statusCode=404;r.end('{}')}).listen(8080,'127.0.0.1');
